// Learn more about Tauri commands at https://tauri.app/develop/calling-rust/
use base64::{engine::general_purpose::STANDARD, Engine as _};
use lopdf::Document as LopdfDocument;
use memchr::memmem;
use once_cell::sync::Lazy;
use parking_lot::{Mutex, RwLock};
use pdf_extract::{output_doc_page, Document, PlainTextOutput};
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::Cursor;
use std::process::Command;
use std::sync::Arc;

// MuPDF for rendering
use image::{ImageBuffer, Rgb, RgbImage};
use mupdf::{Document as MupdfDocument, Matrix};

/// Number of pages per chunk
/// Reduced to 32 pages to keep chunk sizes under Tauri IPC limits (~50MB target)
/// The image-heavy section around page 4757 has ~2.3MB per page, so 32 pages ≈ 75MB
const CHUNK_SIZE: u32 = 32;

/// Threshold for preloading next chunk (pages before end of current chunk)
const PRELOAD_THRESHOLD: u32 = 4;

/// Maximum number of chunks to keep in memory (sliding window)
/// Set to 8 for lower memory usage
const MAX_CACHED_CHUNKS: usize = 8;

/// Path to qpdf executable
const QPDF_FALLBACK_PATH: &str = r"C:\Program Files\qpdf 12.2.0\bin\qpdf.exe";

// Global state for cached PDF text content
static PDF_CACHE: Lazy<RwLock<Option<PdfTextCache>>> = Lazy::new(|| RwLock::new(None));

// Global state for chunked PDF data
static CHUNK_CACHE: Lazy<RwLock<Option<ChunkCache>>> = Lazy::new(|| RwLock::new(None));

// Flag to track if text extraction is in progress
static TEXT_EXTRACTION_IN_PROGRESS: Lazy<RwLock<bool>> = Lazy::new(|| RwLock::new(false));

// Mutex map for chunk extraction to prevent concurrent extraction of the same chunk
static CHUNK_EXTRACTION_LOCKS: Lazy<RwLock<HashMap<u32, Arc<Mutex<()>>>>> =
    Lazy::new(|| RwLock::new(HashMap::new()));

/// Cached PDF text content for fast searching (ASCII normalized)
#[derive(Clone)]
struct PdfTextCache {
    /// ASCII-normalized text content per page (1-indexed)
    pages: HashMap<u32, String>,
}

/// Cached chunk information
struct ChunkCache {
    /// File path for large file loading (if available)
    file_path: Option<String>,
    /// Original PDF bytes (kept in memory for chunk extraction) - Arc to avoid cloning
    original_pdf: Arc<Vec<u8>>,
    /// Total number of pages in the PDF
    total_pages: u32,
    /// Number of chunks
    num_chunks: u32,
    /// Cached chunk data (chunk_index -> raw PDF bytes)
    chunks: HashMap<u32, Vec<u8>>,
}

/// Information about the loaded PDF chunks
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChunkInfo {
    /// Total number of pages in the PDF
    pub total_pages: u32,
    /// Number of chunks
    pub num_chunks: u32,
    /// Pages per chunk
    pub chunk_size: u32,
    /// Preload threshold (pages before end to trigger preload)
    pub preload_threshold: u32,
}

/// Search results from a PDF search - just page numbers
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SearchResults {
    /// Total number of pages with matches
    pub total: usize,
    /// List of page numbers containing matches (1-indexed)
    pub pages: Vec<u32>,
    /// Search query used
    pub query: String,
}

/// Options for searching
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SearchOptions {
    /// Maximum number of results to return (default: 1000)
    #[serde(default = "default_max_results")]
    pub max_results: usize,
}

fn default_max_results() -> usize {
    1000
}

impl Default for SearchOptions {
    fn default() -> Self {
        Self { max_results: 1000 }
    }
}

/// Initialize PDF chunking - loads the PDF and prepares chunk info
/// Text extraction happens in background to avoid blocking
#[tauri::command]
fn init_pdf_chunks(pdf_base64: String) -> Result<ChunkInfo, String> {
    println!("[Rust] init_pdf_chunks called");

    // Decode base64 to bytes
    let pdf_bytes = STANDARD
        .decode(&pdf_base64)
        .map_err(|e| format!("Failed to decode base64: {}", e))?;

    println!("[Rust] PDF bytes decoded, size: {} bytes", pdf_bytes.len());

    // Load PDF to get page count
    let doc =
        LopdfDocument::load_mem(&pdf_bytes).map_err(|e| format!("Failed to load PDF: {}", e))?;

    let total_pages = doc.get_pages().len() as u32;
    let num_chunks = (total_pages + CHUNK_SIZE - 1) / CHUNK_SIZE;

    println!(
        "[Rust] PDF has {} pages, will be split into {} chunks of {} pages each",
        total_pages, num_chunks, CHUNK_SIZE
    );

    // Wrap in Arc to avoid cloning when extracting chunks
    let pdf_arc = Arc::new(pdf_bytes);

    // Store chunk cache (chunks extracted on demand)
    {
        let mut cache = CHUNK_CACHE.write();
        *cache = Some(ChunkCache {
            file_path: None,
            original_pdf: Arc::clone(&pdf_arc),
            total_pages,
            num_chunks,
            chunks: HashMap::with_capacity(num_chunks as usize),
        });
    }

    // Mark text extraction as in progress
    {
        let mut flag = TEXT_EXTRACTION_IN_PROGRESS.write();
        *flag = true;
    }

    // Extract text in background thread for large PDFs to avoid blocking UI
    let pdf_for_text = Arc::clone(&pdf_arc);
    std::thread::spawn(move || {
        let result = extract_text_for_search(&pdf_for_text);

        // Mark extraction as complete
        {
            let mut flag = TEXT_EXTRACTION_IN_PROGRESS.write();
            *flag = false;
        }

        if let Err(e) = result {
            eprintln!("[Rust] Background text extraction failed: {}", e);
        }
    });

    Ok(ChunkInfo {
        total_pages,
        num_chunks,
        chunk_size: CHUNK_SIZE,
        preload_threshold: PRELOAD_THRESHOLD,
    })
}

/// Initialize PDF from file path - more efficient for large files (avoids base64)
/// Uses qpdf for fast page count extraction on large files
#[tauri::command]
fn init_pdf_from_path(file_path: String) -> Result<ChunkInfo, String> {
    println!("[Rust] init_pdf_from_path called: {}", file_path);

    let start_time = std::time::Instant::now();

    // Get file size to decide strategy
    let file_size = std::fs::metadata(&file_path)
        .map_err(|e| format!("Failed to get file metadata: {}", e))?
        .len();

    println!("[Rust] PDF file size: {} bytes", file_size);

    // For large files (>100MB), use qpdf which is much faster
    let total_pages = if file_size > 100 * 1024 * 1024 {
        println!("[Rust] Using qpdf for fast page count...");
        get_page_count_qpdf(&file_path)?
    } else {
        // For smaller files, use lopdf (still fast enough)
        let pdf_bytes =
            std::fs::read(&file_path).map_err(|e| format!("Failed to read file: {}", e))?;
        let doc = LopdfDocument::load_mem(&pdf_bytes)
            .map_err(|e| format!("Failed to load PDF: {}", e))?;
        doc.get_pages().len() as u32
    };

    let num_chunks = (total_pages + CHUNK_SIZE - 1) / CHUNK_SIZE;

    println!(
        "[Rust] PDF has {} pages, will be split into {} chunks of {} pages each (took {:?})",
        total_pages,
        num_chunks,
        CHUNK_SIZE,
        start_time.elapsed()
    );

    // Store file path for qpdf-based chunk extraction
    {
        let mut cache = CHUNK_CACHE.write();
        *cache = Some(ChunkCache {
            file_path: Some(file_path.clone()),
            original_pdf: Arc::new(Vec::new()), // Empty - we'll use qpdf instead
            total_pages,
            num_chunks,
            chunks: HashMap::with_capacity(num_chunks as usize),
        });
    }

    // Mark text extraction as in progress
    {
        let mut flag = TEXT_EXTRACTION_IN_PROGRESS.write();
        *flag = true;
    }

    // Extract text in background thread (use smaller batches for large files)
    let file_path_clone = file_path.clone();
    std::thread::spawn(move || {
        let result = extract_text_for_search_from_path(&file_path_clone);

        // Mark extraction as complete
        {
            let mut flag = TEXT_EXTRACTION_IN_PROGRESS.write();
            *flag = false;
        }

        if let Err(e) = result {
            eprintln!("[Rust] Background text extraction failed: {}", e);
        }
    });

    Ok(ChunkInfo {
        total_pages,
        num_chunks,
        chunk_size: CHUNK_SIZE,
        preload_threshold: PRELOAD_THRESHOLD,
    })
}

/// Get page count using qpdf (very fast for large files)
fn get_page_count_qpdf(file_path: &str) -> Result<u32, String> {
    let qpdf_path = get_qpdf_path()
        .ok_or_else(|| "qpdf not found (checked next to exe and system path)".to_string())?;
    let output = Command::new(qpdf_path)
        .args(["--show-npages", file_path])
        .output()
        .map_err(|e| format!("Failed to run qpdf: {}", e))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("qpdf failed: {}", stderr));
    }

    let stdout = String::from_utf8_lossy(&output.stdout);
    stdout
        .trim()
        .parse::<u32>()
        .map_err(|e| format!("Failed to parse page count: {}", e))
}

/// Extract a chunk using qpdf (blazingly fast for large files)
/// Returns raw bytes for efficient Tauri 2.x binary transfer
fn extract_chunk_qpdf(
    file_path: &str,
    chunk_index: u32,
    total_pages: u32,
) -> Result<Vec<u8>, String> {
    let qpdf_path = get_qpdf_path()
        .ok_or_else(|| "qpdf not found (checked next to exe and system path)".to_string())?;
    let start_page = chunk_index * CHUNK_SIZE + 1;
    let end_page = ((chunk_index + 1) * CHUNK_SIZE).min(total_pages);

    println!(
        "[Rust] Extracting chunk {} (pages {}-{}) using qpdf",
        chunk_index, start_page, end_page
    );

    let start_time = std::time::Instant::now();

    // Create temp file for output
    let temp_dir = std::env::temp_dir();
    let temp_file = temp_dir.join(format!(
        "origami_chunk_{}_{}.pdf",
        chunk_index,
        std::process::id()
    ));
    let temp_path = temp_file.to_string_lossy().to_string();

    // Run qpdf to extract page range
    let page_range = format!("{}-{}", start_page, end_page);
    let output = Command::new(qpdf_path)
        .args([
            file_path,
            "--pages",
            file_path,
            &page_range,
            "--",
            &temp_path,
        ])
        .output()
        .map_err(|e| format!("Failed to run qpdf: {}", e))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("qpdf extraction failed: {}", stderr));
    }

    // Read the extracted chunk
    let chunk_bytes =
        std::fs::read(&temp_file).map_err(|e| format!("Failed to read extracted chunk: {}", e))?;

    // Delete temp file
    let _ = std::fs::remove_file(&temp_file);

    println!(
        "[Rust] Chunk {} extracted: {} bytes (took {:?})",
        chunk_index,
        chunk_bytes.len(),
        start_time.elapsed()
    );

    Ok(chunk_bytes)
}

/// Extract text from PDF file path for search functionality using pdftotext
fn extract_text_for_search_from_path(file_path: &str) -> Result<(), String> {
    let start_time = std::time::Instant::now();
    println!(
        "[Rust] Starting text extraction for search from: {}",
        file_path
    );

    // Get total pages first
    let total_pages = get_page_count_qpdf(file_path)?;
    println!("[Rust] Total pages to extract text from: {}", total_pages);

    // Try pdftotext extraction first (much faster for large files)
    match extract_text_with_pdftotext(file_path, total_pages) {
        Ok(()) => {
            println!(
                "[Rust] Text extraction completed using pdftotext in {:?}",
                start_time.elapsed()
            );
            return Ok(());
        }
        Err(e) => {
            println!(
                "[Rust] pdftotext extraction failed, falling back to pdf-extract: {}",
                e
            );
        }
    }

    // Fallback to pdf-extract
    let pdf_bytes = std::fs::read(file_path).map_err(|e| format!("Failed to read file: {}", e))?;

    extract_text_for_search(&pdf_bytes)
}

/// Fallback path to pdftotext executable (from Poppler or xpdf)
const PDFTOTEXT_FALLBACK_PATH: &str = r"C:\Program Files\poppler-24.08.0\Library\bin\pdftotext.exe";

/// Get the path to pdftotext executable
/// First checks in external/poppler/ relative to the executable, then falls back to system path
fn get_pdftotext_path() -> Option<String> {
    // First, try to find pdftotext in external/poppler/ relative to the executable
    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(exe_dir) = exe_path.parent() {
            // Check external/poppler/pdftotext.exe
            let external_pdftotext = exe_dir
                .join("external")
                .join("poppler")
                .join("pdftotext.exe");
            if external_pdftotext.exists() {
                println!("[Rust] Found pdftotext at: {:?}", external_pdftotext);
                return Some(external_pdftotext.to_string_lossy().to_string());
            }

            // Also check directly next to executable as fallback
            let local_pdftotext = exe_dir.join("pdftotext.exe");
            if local_pdftotext.exists() {
                println!(
                    "[Rust] Found pdftotext next to executable: {:?}",
                    local_pdftotext
                );
                return Some(local_pdftotext.to_string_lossy().to_string());
            }
        }
    }

    // Fall back to system path
    if std::path::Path::new(PDFTOTEXT_FALLBACK_PATH).exists() {
        println!(
            "[Rust] Found pdftotext at system path: {}",
            PDFTOTEXT_FALLBACK_PATH
        );
        return Some(PDFTOTEXT_FALLBACK_PATH.to_string());
    }

    None
}

/// Get the path to qpdf executable
/// First checks in external/qpdf/ relative to the executable, then falls back to system path
fn get_qpdf_path() -> Option<String> {
    // First, try to find qpdf in external/poppler/ relative to the executable
    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(exe_dir) = exe_path.parent() {
            // Check external/qpdf/qpdf.exe
            let external_qpdf = exe_dir.join("external").join("qpdf").join("qpdf.exe");
            if external_qpdf.exists() {
                println!("[Rust] Found qpdf at: {:?}", external_qpdf);
                return Some(external_qpdf.to_string_lossy().to_string());
            }

            // Also check directly next to executable as fallback
            let local_qpdf = exe_dir.join("qpdf.exe");
            if local_qpdf.exists() {
                println!("[Rust] Found qpdf next to executable: {:?}", local_qpdf);
                return Some(local_qpdf.to_string_lossy().to_string());
            }
        }
    }

    // Fall back to system path
    if std::path::Path::new(QPDF_FALLBACK_PATH).exists() {
        println!("[Rust] Found qpdf at system path: {}", QPDF_FALLBACK_PATH);
        return Some(QPDF_FALLBACK_PATH.to_string());
    }

    None
}

/// Extract text using pdftotext - extract all pages at once (most efficient)
fn extract_text_with_pdftotext(file_path: &str, total_pages: u32) -> Result<(), String> {
    // Check if pdftotext exists
    let pdftotext_path = get_pdftotext_path()
        .ok_or_else(|| "pdftotext not found (checked next to exe and system path)".to_string())?;

    println!(
        "[Rust] Extracting text using pdftotext for {} pages...",
        total_pages
    );
    let start_time = std::time::Instant::now();

    // Extract all text at once - pdftotext handles the entire PDF efficiently
    // Using -raw to get plain text without layout (faster)
    let output = Command::new(&pdftotext_path)
        .args([
            "-enc", "UTF-8", "-eol", "unix", file_path, "-", // output to stdout
        ])
        .output()
        .map_err(|e| format!("Failed to run pdftotext: {}", e))?;

    if !output.status.success() {
        return Err(format!(
            "pdftotext failed: {}",
            String::from_utf8_lossy(&output.stderr)
        ));
    }

    let full_text = String::from_utf8_lossy(&output.stdout);
    println!(
        "[Rust] pdftotext extracted {} bytes of text in {:?}",
        full_text.len(),
        start_time.elapsed()
    );

    // For now, store all text as page 1 since pdftotext doesn't give us page boundaries easily
    // We could use form feed characters (\x0c) to split pages if needed
    let mut all_pages: HashMap<u32, String> = HashMap::new();

    // Split by form feed character (page break)
    let pages: Vec<&str> = full_text.split('\x0c').collect();
    println!("[Rust] Found {} pages from form feed splits", pages.len());

    let mut sample_shown = false;
    for (idx, page_text) in pages.iter().enumerate() {
        let page_num = (idx + 1) as u32;
        let ascii_text = normalize_to_ascii(page_text);

        if !ascii_text.trim().is_empty() {
            // Show sample from first page with text
            if !sample_shown {
                let sample: String = ascii_text.chars().take(100).collect();
                let clean_sample = sample
                    .replace('\n', " ")
                    .replace('\r', "")
                    .replace("  ", " ");
                println!("[Rust] Sample text: {:?}", clean_sample.trim());
                sample_shown = true;
            }
            all_pages.insert(page_num, ascii_text);
        }
    }

    let num_pages = all_pages.len();
    println!(
        "[Rust] Text extracted from {}/{} pages using pdftotext (ASCII normalized) in {:?}",
        num_pages,
        total_pages,
        start_time.elapsed()
    );

    // Write extracted text to a debug file
    let debug_file_path = format!("{}.extracted_text.txt", file_path);
    println!("[Rust] Writing extracted text to: {}", debug_file_path);

    let mut debug_content = String::new();
    let mut sorted_pages: Vec<_> = all_pages.iter().collect();
    sorted_pages.sort_by_key(|(page_num, _)| *page_num);

    for (page_num, text) in sorted_pages {
        debug_content.push_str(&format!("\n===== PAGE {} =====\n", page_num));
        debug_content.push_str(text);
        debug_content.push_str("\n");
    }

    match std::fs::write(&debug_file_path, &debug_content) {
        Ok(_) => println!(
            "[Rust] Debug text file written successfully ({} bytes)",
            debug_content.len()
        ),
        Err(e) => println!("[Rust] Warning: Failed to write debug text file: {}", e),
    }

    // Store in text cache
    {
        let mut write_guard = PDF_CACHE.write();
        *write_guard = Some(PdfTextCache { pages: all_pages });
    }

    Ok(())
}

/// Extract text from PDF for search functionality (fallback method)
/// Normalizes text to ASCII for faster searching
fn extract_text_for_search(pdf_bytes: &[u8]) -> Result<(), String> {
    let start_time = std::time::Instant::now();
    println!("[Rust] Extracting text for search using pdf-extract (fallback)...");

    let mut doc = Document::load_mem(pdf_bytes)
        .map_err(|e| format!("Failed to load PDF for text extraction: {}", e))?;

    // Decrypt if needed
    if doc.is_encrypted() {
        if let Err(e) = doc.decrypt("") {
            println!(
                "[Rust] Warning: Failed to decrypt with empty password: {}",
                e
            );
        }
    }

    let mut page_map: HashMap<u32, String> = HashMap::new();

    let pages = doc.get_pages();
    let mut page_nums: Vec<u32> = pages.keys().cloned().collect();
    page_nums.sort_unstable();

    let total_pages = page_nums.len();
    println!(
        "[Rust] Extracting text from {} pages using pdf-extract",
        total_pages
    );

    let mut last_progress = 0;
    let mut last_sample = String::new();

    for (idx, page_num) in page_nums.iter().enumerate() {
        let mut page_buffer = String::new();
        {
            let mut output = PlainTextOutput::new(&mut page_buffer);
            if let Err(e) = output_doc_page(&doc, &mut output, *page_num) {
                if idx < 5 {
                    println!(
                        "[Rust] Warning: Failed to extract text from page {}: {}",
                        page_num, e
                    );
                }
                continue;
            }
        }

        // Normalize to ASCII - keep only ASCII chars and convert to lowercase
        let ascii_text = normalize_to_ascii(&page_buffer);

        // Capture sample for logging
        if last_sample.is_empty() && !ascii_text.trim().is_empty() {
            last_sample = ascii_text.chars().take(100).collect();
        }

        page_map.insert(*page_num, ascii_text);

        // Log progress every 10%
        let progress = ((idx + 1) * 100) / total_pages;
        if progress >= last_progress + 10 {
            println!(
                "[Rust] Text extraction progress: {}/{} pages ({}%)",
                idx + 1,
                total_pages,
                progress
            );
            if !last_sample.is_empty() {
                println!(
                    "[Rust] Sample text: {:?}",
                    last_sample.replace('\n', " ").replace('\r', "")
                );
                last_sample.clear();
            }
            last_progress = progress;
        }
    }

    let num_pages = page_map.len() as u32;
    println!(
        "[Rust] Text extracted from {} pages (ASCII normalized) in {:?}",
        num_pages,
        start_time.elapsed()
    );

    // Store in text cache
    {
        let mut write_guard = PDF_CACHE.write();
        *write_guard = Some(PdfTextCache { pages: page_map });
    }

    Ok(())
}

/// Normalize text to ASCII lowercase for search indexing
/// - Converts to ASCII lowercase
/// - Replaces non-ASCII with space
/// - Converts tabs and newlines to spaces
/// - Collapses multiple whitespaces into single space
fn normalize_to_ascii(text: &str) -> String {
    let mut result = String::with_capacity(text.len());
    let mut last_was_space = true; // Start true to skip leading spaces

    for c in text.chars() {
        let normalized = if c.is_ascii() {
            // Convert tabs, newlines, and other whitespace to space
            if c.is_ascii_whitespace() {
                ' '
            } else {
                c.to_ascii_lowercase()
            }
        } else {
            // Replace non-ASCII with space to preserve word boundaries
            ' '
        };

        // Collapse multiple spaces into one
        if normalized == ' ' {
            if !last_was_space {
                result.push(' ');
                last_was_space = true;
            }
        } else {
            result.push(normalized);
            last_was_space = false;
        }
    }

    // Trim trailing space
    if result.ends_with(' ') {
        result.pop();
    }

    result
}

/// Get a specific chunk of the PDF (0-indexed)
/// Returns raw bytes for efficient binary transfer in Tauri 2.x
#[tauri::command]
async fn get_pdf_chunk(chunk_index: u32) -> Result<Vec<u8>, String> {
    println!("[Rust] get_pdf_chunk called for chunk {}", chunk_index);

    // First check if already cached (read lock)
    {
        let cache_guard = CHUNK_CACHE.read();
        let cache = cache_guard
            .as_ref()
            .ok_or_else(|| "No PDF loaded. Call init_pdf_chunks first.".to_string())?;

        if chunk_index >= cache.num_chunks {
            return Err(format!(
                "Chunk index {} out of range (0-{})",
                chunk_index,
                cache.num_chunks - 1
            ));
        }

        if let Some(chunk_data) = cache.chunks.get(&chunk_index) {
            println!("[Rust] Returning cached chunk {}", chunk_index);
            return Ok(chunk_data.clone());
        }
    }

    // Extract the chunk in a blocking task to avoid freezing the UI
    let chunk_data = tauri::async_runtime::spawn_blocking(move || extract_chunk(chunk_index))
        .await
        .map_err(|e| format!("Task join error: {}", e))??;

    // Cache the chunk (write lock)
    {
        let mut cache = CHUNK_CACHE.write();
        if let Some(ref mut c) = *cache {
            c.chunks.insert(chunk_index, chunk_data.clone());
        }
    }

    println!("[Rust] Chunk {} extracted and cached", chunk_index);
    Ok(chunk_data)
}

/// Threshold for using file-based transfer (50MB)
const FILE_TRANSFER_THRESHOLD: usize = 50 * 1024 * 1024;

/// Get a specific chunk of the PDF, writing to file if too large for IPC
/// Returns the file path for large chunks, or empty string for small chunks (use get_pdf_chunk)
#[tauri::command]
async fn get_pdf_chunk_as_file(chunk_index: u32) -> Result<String, String> {
    println!(
        "[Rust] get_pdf_chunk_as_file called for chunk {}",
        chunk_index
    );

    // First check if already cached
    let chunk_data = {
        let cache_guard = CHUNK_CACHE.read();
        let cache = cache_guard
            .as_ref()
            .ok_or_else(|| "No PDF loaded. Call init_pdf_chunks first.".to_string())?;

        if chunk_index >= cache.num_chunks {
            return Err(format!(
                "Chunk index {} out of range (0-{})",
                chunk_index,
                cache.num_chunks - 1
            ));
        }

        cache.chunks.get(&chunk_index).cloned()
    };

    let chunk_data = match chunk_data {
        Some(data) => data,
        None => {
            // Extract the chunk
            let data = tauri::async_runtime::spawn_blocking(move || extract_chunk(chunk_index))
                .await
                .map_err(|e| format!("Task join error: {}", e))??;

            // Cache the chunk
            {
                let mut cache = CHUNK_CACHE.write();
                if let Some(ref mut c) = *cache {
                    c.chunks.insert(chunk_index, data.clone());
                }
            }
            data
        }
    };

    // Check if chunk is large enough to need file-based transfer
    if chunk_data.len() < FILE_TRANSFER_THRESHOLD {
        println!(
            "[Rust] Chunk {} is small ({} bytes), use get_pdf_chunk instead",
            chunk_index,
            chunk_data.len()
        );
        return Ok(String::new()); // Empty string means use get_pdf_chunk
    }

    // Write to temp file
    let temp_dir = std::env::temp_dir();
    let temp_file = temp_dir.join(format!("origami_chunk_{}.pdf", chunk_index));
    let temp_path = temp_file.to_string_lossy().to_string();

    std::fs::write(&temp_file, &chunk_data)
        .map_err(|e| format!("Failed to write chunk to file: {}", e))?;

    println!(
        "[Rust] Chunk {} written to file: {} ({} bytes)",
        chunk_index,
        temp_path,
        chunk_data.len()
    );

    Ok(temp_path)
}

/// Get multiple chunks in parallel (0-indexed)
/// Uses sliding window cache - only keeps MAX_CACHED_CHUNKS chunks nearest to current_chunk
/// Returns raw bytes for efficient Tauri 2.x binary transfer
#[tauri::command]
async fn get_pdf_chunks_parallel(
    chunk_indices: Vec<u32>,
    current_chunk: u32,
) -> Result<HashMap<u32, Vec<u8>>, String> {
    println!(
        "[Rust] get_pdf_chunks_parallel called for {} chunks: {:?}, current_chunk={}",
        chunk_indices.len(),
        chunk_indices,
        current_chunk
    );
    let start_time = std::time::Instant::now();

    // Validate indices first
    {
        let cache_guard = CHUNK_CACHE.read();
        let cache = cache_guard
            .as_ref()
            .ok_or_else(|| "No PDF loaded. Call init_pdf_chunks first.".to_string())?;

        for &idx in &chunk_indices {
            if idx >= cache.num_chunks {
                return Err(format!(
                    "Chunk index {} out of range (0-{})",
                    idx,
                    cache.num_chunks - 1
                ));
            }
        }
    }

    // Separate cached and uncached chunks
    let (cached_indices, to_extract): (Vec<u32>, Vec<u32>) = {
        let cache_guard = CHUNK_CACHE.read();
        let cache = cache_guard.as_ref().unwrap();

        let mut cached = Vec::new();
        let mut to_extract = Vec::new();

        for idx in chunk_indices.clone() {
            if cache.chunks.contains_key(&idx) {
                cached.push(idx);
            } else {
                to_extract.push(idx);
            }
        }

        (cached, to_extract)
    };

    println!(
        "[Rust] {} chunks cached, {} to extract",
        cached_indices.len(),
        to_extract.len()
    );

    // Extract uncached chunks in parallel using rayon
    // Each chunk is cached IMMEDIATELY after extraction to free memory
    let extracted_indices: Vec<u32> = if !to_extract.is_empty() {
        tauri::async_runtime::spawn_blocking(move || {
            to_extract
                .par_iter()
                .filter_map(|&idx| {
                    match extract_chunk(idx) {
                        Ok(data) => {
                            // Cache immediately to free memory from this thread
                            {
                                let mut cache = CHUNK_CACHE.write();
                                if let Some(ref mut c) = *cache {
                                    c.chunks.insert(idx, data);
                                }
                            }
                            Some(idx)
                        }
                        Err(e) => {
                            println!("[Rust] Failed to extract chunk {}: {}", idx, e);
                            None
                        }
                    }
                })
                .collect()
        })
        .await
        .map_err(|e| format!("Task join error: {}", e))?
    } else {
        Vec::new()
    };

    println!(
        "[Rust] Parallel extraction complete: {} new chunks in {:?}",
        extracted_indices.len(),
        start_time.elapsed()
    );

    // Evict chunks that are furthest from current_chunk if cache exceeds limit
    evict_distant_chunks(current_chunk);

    // Now read all requested chunks from cache
    let mut result: HashMap<u32, Vec<u8>> = HashMap::with_capacity(chunk_indices.len());
    {
        let cache_guard = CHUNK_CACHE.read();
        if let Some(ref cache) = *cache_guard {
            for idx in chunk_indices {
                if let Some(chunk_data) = cache.chunks.get(&idx) {
                    result.insert(idx, chunk_data.clone());
                }
            }
        }
    }

    Ok(result)
}

/// Evict chunks that are furthest from the current chunk
/// Keeps only MAX_CACHED_CHUNKS chunks in memory
fn evict_distant_chunks(current_chunk: u32) {
    let mut cache_guard = CHUNK_CACHE.write();
    if let Some(ref mut cache) = *cache_guard {
        let cached_count = cache.chunks.len();
        if cached_count <= MAX_CACHED_CHUNKS {
            return;
        }

        // Sort cached chunk indices by distance from current_chunk
        let mut indices: Vec<u32> = cache.chunks.keys().cloned().collect();
        indices.sort_by_key(|&idx| {
            // Distance from current chunk (absolute difference)
            if idx >= current_chunk {
                idx - current_chunk
            } else {
                current_chunk - idx
            }
        });

        // Keep only the nearest MAX_CACHED_CHUNKS chunks
        let to_evict: Vec<u32> = indices.into_iter().skip(MAX_CACHED_CHUNKS).collect();

        if !to_evict.is_empty() {
            println!(
                "[Rust] Evicting {} chunks furthest from chunk {}: {:?}",
                to_evict.len(),
                current_chunk,
                to_evict
            );
            for idx in to_evict {
                cache.chunks.remove(&idx);
            }
            println!("[Rust] Cache now has {} chunks", cache.chunks.len());
        }
    }
}

/// Extract a chunk from the original PDF
/// Uses qpdf for file-based PDFs (fast), lopdf for in-memory PDFs
/// Returns raw bytes for efficient Tauri 2.x binary transfer
fn extract_chunk(chunk_index: u32) -> Result<Vec<u8>, String> {
    // Get or create a lock for this specific chunk
    let lock = {
        let mut locks = CHUNK_EXTRACTION_LOCKS.write();
        locks
            .entry(chunk_index)
            .or_insert_with(|| Arc::new(Mutex::new(())))
            .clone()
    };

    // Acquire the lock for this chunk to prevent concurrent extraction
    let _guard = lock.lock();

    // Check again if the chunk was extracted while we were waiting for the lock
    {
        let cache_guard = CHUNK_CACHE.read();
        if let Some(cache) = cache_guard.as_ref() {
            if let Some(chunk_data) = cache.chunks.get(&chunk_index) {
                println!(
                    "[Rust] Chunk {} already extracted while waiting for lock",
                    chunk_index
                );
                return Ok(chunk_data.clone());
            }
        }
    }

    let (file_path, original_pdf, total_pages) = {
        let cache_guard = CHUNK_CACHE.read();
        let cache = cache_guard
            .as_ref()
            .ok_or_else(|| "No PDF loaded.".to_string())?;
        (
            cache.file_path.clone(),
            Arc::clone(&cache.original_pdf),
            cache.total_pages,
        )
    };

    // Use qpdf if we have a file path (much faster for large files)
    if let Some(path) = file_path {
        return extract_chunk_qpdf(&path, chunk_index, total_pages);
    }

    // Fall back to lopdf for in-memory PDFs (smaller files loaded via base64)
    let start_page = chunk_index * CHUNK_SIZE + 1; // 1-indexed
    let end_page = ((chunk_index + 1) * CHUNK_SIZE).min(total_pages);

    println!(
        "[Rust] Extracting chunk {} (pages {}-{}) using lopdf",
        chunk_index, start_page, end_page
    );

    // Load the original PDF
    let mut doc =
        LopdfDocument::load_mem(&original_pdf).map_err(|e| format!("Failed to load PDF: {}", e))?;

    // Get all page numbers - use sort_unstable for better performance
    let mut sorted_pages: Vec<u32> = doc.get_pages().keys().cloned().collect();
    sorted_pages.sort_unstable();

    // Collect page numbers to delete (pages outside our chunk range)
    // Pre-allocate with estimated capacity
    let estimated_delete_count = sorted_pages
        .len()
        .saturating_sub((end_page - start_page + 1) as usize);
    let mut pages_to_delete: Vec<u32> = Vec::with_capacity(estimated_delete_count);

    for &page_num in &sorted_pages {
        if page_num < start_page || page_num > end_page {
            pages_to_delete.push(page_num);
        }
    }

    // Delete pages in batches for better performance (reverse order)
    // lopdf handles batch deletions more efficiently
    pages_to_delete.reverse();
    if !pages_to_delete.is_empty() {
        doc.delete_pages(&pages_to_delete);
    }

    // Pre-allocate buffer with estimated size (rough estimate: original size / num_chunks)
    let estimated_size = original_pdf.len() / (total_pages as usize / CHUNK_SIZE as usize).max(1);
    let mut buffer = Vec::with_capacity(estimated_size);
    doc.save_to(&mut Cursor::new(&mut buffer))
        .map_err(|e| format!("Failed to save chunk PDF: {}", e))?;

    println!(
        "[Rust] Chunk {} created: {} bytes",
        chunk_index,
        buffer.len()
    );

    Ok(buffer)
}

/// Unload a chunk from cache to free memory
#[tauri::command]
fn unload_chunk(chunk_index: u32) -> Result<(), String> {
    println!("[Rust] unload_chunk called for chunk {}", chunk_index);

    let mut cache = CHUNK_CACHE.write();
    if let Some(ref mut c) = *cache {
        c.chunks.remove(&chunk_index);
        println!("[Rust] Chunk {} unloaded from cache", chunk_index);
    }

    Ok(())
}

/// Get which chunk a page belongs to (0-indexed chunk, 1-indexed page)
#[tauri::command]
fn get_chunk_for_page(page: u32) -> u32 {
    if page == 0 {
        return 0;
    }
    (page - 1) / CHUNK_SIZE
}

/// Get page range for a chunk
#[tauri::command]
fn get_chunk_page_range(chunk_index: u32) -> Result<(u32, u32), String> {
    let cache_guard = CHUNK_CACHE.read();
    let cache = cache_guard
        .as_ref()
        .ok_or_else(|| "No PDF loaded.".to_string())?;

    let start_page = chunk_index * CHUNK_SIZE + 1;
    let end_page = ((chunk_index + 1) * CHUNK_SIZE).min(cache.total_pages);

    Ok((start_page, end_page))
}

/// Legacy: Extract text from a PDF file and cache it (for backward compatibility)
#[tauri::command]
fn load_pdf_text(pdf_base64: String) -> Result<u32, String> {
    println!("[Rust] load_pdf_text called (legacy)");

    let pdf_bytes = STANDARD
        .decode(&pdf_base64)
        .map_err(|e| format!("Failed to decode base64: {}", e))?;

    extract_text_for_search(&pdf_bytes)?;

    let cache_guard = PDF_CACHE.read();
    let cache = cache_guard.as_ref().ok_or("Cache not populated")?;

    Ok(cache.pages.len() as u32)
}

/// Check if search is ready (text extraction complete)
#[tauri::command]
fn is_search_ready() -> bool {
    let in_progress = *TEXT_EXTRACTION_IN_PROGRESS.read();
    let has_cache = PDF_CACHE.read().is_some();
    !in_progress && has_cache
}

/// Search through the cached PDF text - returns pages containing matches
#[tauri::command]
fn search_pdf(query: String, options: Option<SearchOptions>) -> Result<SearchResults, String> {
    println!("[Rust] search_pdf called with query: {:?}", query);

    let options = options.unwrap_or_default();

    let cache_guard = PDF_CACHE.read();
    let cache = match cache_guard.as_ref() {
        Some(c) => c,
        None => {
            // Check if text extraction is in progress
            let in_progress = *TEXT_EXTRACTION_IN_PROGRESS.read();
            if in_progress {
                return Err("Text extraction is still in progress. Please wait...".to_string());
            } else {
                return Err("No PDF loaded. Call init_pdf_chunks first.".to_string());
            }
        }
    };

    if query.is_empty() {
        return Ok(SearchResults {
            total: 0,
            pages: vec![],
            query,
        });
    }

    // Normalize query to ASCII lowercase (same as indexed text)
    let search_pattern = normalize_to_ascii(&query);

    println!("[Rust] Normalized search pattern: {:?}", search_pattern);

    // Get sorted page numbers for deterministic ordering
    let mut page_nums: Vec<u32> = cache.pages.keys().cloned().collect();
    page_nums.sort_unstable();

    // Use Rayon for parallel page search - just find which pages contain the pattern
    let matching_pages: Vec<u32> = page_nums
        .par_iter()
        .filter_map(|&page_num| {
            let page_text = cache.pages.get(&page_num)?;

            // Use memchr's SIMD-optimized substring finder
            let finder = memmem::Finder::new(search_pattern.as_bytes());
            if finder.find(page_text.as_bytes()).is_some() {
                Some(page_num)
            } else {
                None
            }
        })
        .collect();

    // Sort and limit results
    let mut pages: Vec<u32> = matching_pages;
    pages.sort_unstable();
    pages.truncate(options.max_results);

    println!(
        "[Rust] Search complete. Found {} pages with matches",
        pages.len()
    );

    Ok(SearchResults {
        total: pages.len(),
        pages,
        query,
    })
}

/// Get text content for a specific page
#[tauri::command]
fn get_page_text(page: u32) -> Result<String, String> {
    let cache_guard = PDF_CACHE.read();
    let cache = cache_guard
        .as_ref()
        .ok_or_else(|| "No PDF loaded.".to_string())?;

    cache
        .pages
        .get(&page)
        .cloned()
        .ok_or_else(|| format!("Page {} not found", page))
}

/// Render a PDF page to PNG using MuPDF
/// Returns base64-encoded PNG image data
#[tauri::command]
async fn render_page_mupdf(
    pdf_bytes: Vec<u8>,
    page_num: u32,
    scale: f32,
) -> Result<String, String> {
    println!(
        "[Rust] render_page_mupdf called for page {}, scale {}",
        page_num, scale
    );

    // Spawn blocking task for MuPDF rendering
    let image_data = tauri::async_runtime::spawn_blocking(move || -> Result<Vec<u8>, String> {
        // Load PDF with MuPDF
        let doc = MupdfDocument::from_bytes(&pdf_bytes, "application/pdf")
            .map_err(|e| format!("Failed to open PDF with MuPDF: {}", e))?;

        let page_count =
            doc.page_count()
                .map_err(|e| format!("Failed to get page count: {}", e))? as u32;

        if page_num < 1 || page_num > page_count {
            return Err(format!(
                "Invalid page number: {} (document has {} pages)",
                page_num, page_count
            ));
        }

        // Load the page (MuPDF uses 0-based indexing)
        let page = doc
            .load_page((page_num - 1) as i32)
            .map_err(|e| format!("Failed to load page {}: {}", page_num, e))?;

        // Get page bounds
        let bounds = page
            .bounds()
            .map_err(|e| format!("Failed to get page bounds: {}", e))?;

        // Calculate dimensions with scale
        let width = (bounds.x1 - bounds.x0) * scale;
        let height = (bounds.y1 - bounds.y0) * scale;

        // Create a scaling matrix
        let matrix = Matrix::new_scale(scale, scale);

        // Render to pixmap
        let colorspace = mupdf::Colorspace::device_rgb();
        let pixmap = page
            .to_pixmap(&matrix, &colorspace, false, true)
            .map_err(|e| format!("Failed to render page to pixmap: {}", e))?;

        // Get pixmap dimensions and data
        let pixmap_width = pixmap.width() as u32;
        let pixmap_height = pixmap.height() as u32;
        let samples = pixmap.samples();

        // MuPDF pixmap data is in RGB format, convert to image crate format
        let img: RgbImage = ImageBuffer::from_fn(pixmap_width, pixmap_height, |x, y| {
            let offset = ((y * pixmap_width + x) * 3) as usize;
            if offset + 2 < samples.len() {
                Rgb([samples[offset], samples[offset + 1], samples[offset + 2]])
            } else {
                Rgb([255, 255, 255]) // White fallback
            }
        });

        // Encode to PNG
        let mut png_data = Vec::new();
        img.write_to(
            &mut std::io::Cursor::new(&mut png_data),
            image::ImageFormat::Png,
        )
        .map_err(|e| format!("Failed to encode PNG: {}", e))?;

        println!(
            "[Rust] Page {} rendered: {}x{} pixels, {} bytes PNG",
            page_num,
            pixmap_width,
            pixmap_height,
            png_data.len()
        );

        Ok(png_data)
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))??;

    // Encode to base64
    let base64_image = STANDARD.encode(&image_data);
    Ok(base64_image)
}

/// Render a PDF page from chunk to PNG using MuPDF
/// Takes chunk_index and local page number within that chunk
#[tauri::command]
async fn render_page_from_chunk_mupdf(
    chunk_index: u32,
    local_page: u32,
    scale: f32,
) -> Result<String, String> {
    println!(
        "[Rust] render_page_from_chunk_mupdf called for chunk {}, local page {}, scale {}",
        chunk_index, local_page, scale
    );

    // Get the chunk bytes
    let (num_chunks, chunk_data_opt) = {
        let cache_guard = CHUNK_CACHE.read();
        let cache = cache_guard
            .as_ref()
            .ok_or_else(|| "No PDF loaded. Call init_pdf_chunks first.".to_string())?;

        if chunk_index >= cache.num_chunks {
            return Err(format!(
                "Chunk index {} out of range (0-{})",
                chunk_index,
                cache.num_chunks - 1
            ));
        }

        let num_chunks = cache.num_chunks;
        let chunk_data_opt = cache.chunks.get(&chunk_index).cloned();
        (num_chunks, chunk_data_opt)
    }; // Lock released here

    let chunk_bytes = if let Some(chunk_data) = chunk_data_opt {
        chunk_data
    } else {
        // Need to extract chunk first
        let data = tauri::async_runtime::spawn_blocking(move || extract_chunk(chunk_index))
            .await
            .map_err(|e| format!("Task join error: {}", e))??;

        // Cache it
        {
            let mut cache = CHUNK_CACHE.write();
            if let Some(ref mut c) = *cache {
                c.chunks.insert(chunk_index, data.clone());
            }
        }
        data
    };

    // Render using MuPDF
    render_page_mupdf(chunk_bytes, local_page, scale).await
}

/// Render multiple pages in parallel using MuPDF
/// Returns a map of global page numbers to base64-encoded PNG images
#[tauri::command]
async fn render_pages_parallel_mupdf(
    page_numbers: Vec<u32>,
    scale: f32,
) -> Result<HashMap<u32, String>, String> {
    println!(
        "[Rust] render_pages_parallel_mupdf called for {} pages at scale {}",
        page_numbers.len(),
        scale
    );

    if page_numbers.is_empty() {
        return Ok(HashMap::new());
    }

    let start_time = std::time::Instant::now();

    // Group pages by their chunks
    let mut pages_by_chunk: HashMap<u32, Vec<u32>> = HashMap::new();
    for &page_num in &page_numbers {
        let chunk_index = get_chunk_for_page(page_num);
        pages_by_chunk
            .entry(chunk_index)
            .or_insert_with(Vec::new)
            .push(page_num);
    }

    println!(
        "[Rust] Pages span {} chunks: {:?}",
        pages_by_chunk.len(),
        pages_by_chunk.keys().collect::<Vec<_>>()
    );

    // Render pages in parallel using rayon
    let results: Vec<(u32, Result<String, String>)> =
        tauri::async_runtime::spawn_blocking(move || {
            page_numbers
                .par_iter()
                .map(|&page_num| {
                    let result: Result<String, String> = (|| {
                        let chunk_index = get_chunk_for_page(page_num);

                        // Get chunk bytes
                        let chunk_bytes = {
                            let cache_guard = CHUNK_CACHE.read();
                            let cache = cache_guard
                                .as_ref()
                                .ok_or_else(|| "No PDF loaded".to_string())?;

                            if let Some(chunk_data) = cache.chunks.get(&chunk_index) {
                                Ok::<Vec<u8>, String>(chunk_data.clone())
                            } else {
                                // Extract chunk if not cached
                                drop(cache_guard);
                                let data = extract_chunk(chunk_index)?;

                                // Cache it
                                {
                                    let mut cache = CHUNK_CACHE.write();
                                    if let Some(ref mut c) = *cache {
                                        c.chunks.insert(chunk_index, data.clone());
                                    }
                                }
                                Ok(data)
                            }
                        }?;

                        // Calculate local page number within chunk
                        let (start_page, _) = get_chunk_page_range(chunk_index)?;
                        let local_page = page_num - start_page + 1;

                        // Render with MuPDF
                        render_page_with_mupdf_sync(&chunk_bytes, local_page, scale)
                    })();
                    (page_num, result)
                })
                .collect()
        })
        .await
        .map_err(|e| format!("Task join error: {}", e))?;

    // Collect results
    let mut result_map = HashMap::new();
    let mut errors = Vec::new();

    for (page_num, result) in results {
        match result {
            Ok(image_data) => {
                result_map.insert(page_num, image_data);
            }
            Err(e) => {
                errors.push(format!("Page {}: {}", page_num, e));
            }
        }
    }

    if !errors.is_empty() {
        println!("[Rust] Some pages failed to render: {:?}", errors);
    }

    println!(
        "[Rust] Rendered {} pages successfully in {:?}",
        result_map.len(),
        start_time.elapsed()
    );

    Ok(result_map)
}

/// Helper function to render a page synchronously (for use in parallel contexts)
fn render_page_with_mupdf_sync(
    pdf_bytes: &[u8],
    page_num: u32,
    scale: f32,
) -> Result<String, String> {
    // Load PDF with MuPDF
    let doc = MupdfDocument::from_bytes(pdf_bytes, "application/pdf")
        .map_err(|e| format!("Failed to open PDF with MuPDF: {}", e))?;

    let page_count = doc
        .page_count()
        .map_err(|e| format!("Failed to get page count: {}", e))? as u32;

    if page_num < 1 || page_num > page_count {
        return Err(format!(
            "Invalid page number: {} (document has {} pages)",
            page_num, page_count
        ));
    }

    // Load the page (MuPDF uses 0-based indexing)
    let page = doc
        .load_page((page_num - 1) as i32)
        .map_err(|e| format!("Failed to load page {}: {}", page_num, e))?;

    // Get page bounds
    let bounds = page
        .bounds()
        .map_err(|e| format!("Failed to get page bounds: {}", e))?;

    // Calculate dimensions with scale
    let width = (bounds.x1 - bounds.x0) * scale;
    let height = (bounds.y1 - bounds.y0) * scale;

    // Create a scaling matrix
    let matrix = Matrix::new_scale(scale, scale);

    // Render to pixmap
    let colorspace = mupdf::Colorspace::device_rgb();
    let pixmap = page
        .to_pixmap(&matrix, &colorspace, false, true)
        .map_err(|e| format!("Failed to render page to pixmap: {}", e))?;

    // Get pixmap dimensions and data
    let pixmap_width = pixmap.width() as u32;
    let pixmap_height = pixmap.height() as u32;
    let samples = pixmap.samples();

    // MuPDF pixmap data is in RGB format, convert to image crate format
    let img: RgbImage = ImageBuffer::from_fn(pixmap_width, pixmap_height, |x, y| {
        let offset = ((y * pixmap_width + x) * 3) as usize;
        if offset + 2 < samples.len() {
            Rgb([samples[offset], samples[offset + 1], samples[offset + 2]])
        } else {
            Rgb([255, 255, 255]) // White fallback
        }
    });

    // Encode to PNG
    let mut png_data = Vec::new();
    img.write_to(
        &mut std::io::Cursor::new(&mut png_data),
        image::ImageFormat::Png,
    )
    .map_err(|e| format!("Failed to encode PNG: {}", e))?;

    // Encode to base64
    let base64_image = STANDARD.encode(&png_data);
    Ok(base64_image)
}

/// Clear all caches
#[tauri::command]
fn clear_pdf_cache() {
    println!("[Rust] clear_pdf_cache called - wiping all caches");
    *PDF_CACHE.write() = None;
    *CHUNK_CACHE.write() = None;
    *CHUNK_EXTRACTION_LOCKS.write() = HashMap::new();
}

#[tauri::command]
fn greet(name: &str) -> String {
    format!("Hello, {}! You've been greeted from Rust!", name)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_fs::init())
        .invoke_handler(tauri::generate_handler![
            greet,
            // Chunk-based loading
            init_pdf_chunks,
            init_pdf_from_path,
            get_pdf_chunk,
            get_pdf_chunk_as_file,
            get_pdf_chunks_parallel,
            unload_chunk,
            get_chunk_for_page,
            get_chunk_page_range,
            // MuPDF rendering
            render_page_mupdf,
            render_page_from_chunk_mupdf,
            render_pages_parallel_mupdf,
            // Legacy/search
            load_pdf_text,
            search_pdf,
            is_search_ready,
            get_page_text,
            clear_pdf_cache
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
