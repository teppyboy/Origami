// Learn more about Tauri commands at https://tauri.app/develop/calling-rust/
use base64::{engine::general_purpose::STANDARD, Engine as _};
use memchr::memmem;
use once_cell::sync::Lazy;
use parking_lot::RwLock;
use pdf_extract::{output_doc_page, Document, PlainTextOutput};
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::process::Command;
use std::sync::Arc;

// MuPDF for rendering
use image::{ImageBuffer, Rgb, RgbImage};
use mupdf::{Document as MupdfDocument, Matrix};

// Global state for cached PDF text content (for search)
static PDF_CACHE: Lazy<RwLock<Option<PdfTextCache>>> = Lazy::new(|| RwLock::new(None));

// Global state for the loaded PDF document
static PDF_DOCUMENT: Lazy<RwLock<Option<PdfDocument>>> = Lazy::new(|| RwLock::new(None));

// Flag to track if text extraction is in progress
static TEXT_EXTRACTION_IN_PROGRESS: Lazy<RwLock<bool>> = Lazy::new(|| RwLock::new(false));

/// Cached PDF text content for fast searching (ASCII normalized)
#[derive(Clone)]
struct PdfTextCache {
    /// ASCII-normalized text content per page (1-indexed)
    pages: HashMap<u32, String>,
}

/// Loaded PDF document state
struct PdfDocument {
    /// Original PDF bytes (kept for MuPDF re-loading if needed)
    pdf_bytes: Arc<Vec<u8>>,
    /// Total number of pages in the PDF
    total_pages: u32,
    /// File path (if loaded from path)
    #[allow(dead_code)]
    file_path: Option<String>,
}

/// Information about the loaded PDF
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PdfInfo {
    /// Total number of pages in the PDF
    pub total_pages: u32,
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

/// Initialize PDF from base64 - loads the entire PDF into memory
#[tauri::command]
fn init_pdf_mupdf(pdf_base64: String) -> Result<PdfInfo, String> {
    println!("[Rust] init_pdf_mupdf called (base64 input)");

    // Decode base64 to bytes
    let pdf_bytes = STANDARD
        .decode(&pdf_base64)
        .map_err(|e| format!("Failed to decode base64: {}", e))?;

    println!("[Rust] PDF bytes decoded, size: {} bytes", pdf_bytes.len());

    // Load PDF to get page count
    let doc = MupdfDocument::from_bytes(&pdf_bytes, "application/pdf")
        .map_err(|e| format!("Failed to open PDF with MuPDF: {}", e))?;

    let total_pages = doc
        .page_count()
        .map_err(|e| format!("Failed to get page count: {}", e))? as u32;

    println!("[Rust] PDF loaded: {} pages", total_pages);

    // Store in global state
    let pdf_doc = PdfDocument {
        pdf_bytes: Arc::new(pdf_bytes),
        total_pages,
        file_path: None,
    };

    let mut doc_guard = PDF_DOCUMENT.write();
    *doc_guard = Some(pdf_doc);
    drop(doc_guard);

    println!("[Rust] PDF document stored in global state");

    Ok(PdfInfo { total_pages })
}

/// Initialize PDF from file path - more efficient for large files
#[tauri::command]
fn init_pdf_mupdf_from_path(file_path: String) -> Result<PdfInfo, String> {
    println!("[Rust] init_pdf_mupdf_from_path called: {}", file_path);

    let start_time = std::time::Instant::now();

    // Read file
    let pdf_bytes = std::fs::read(&file_path).map_err(|e| format!("Failed to read file: {}", e))?;

    println!("[Rust] PDF file read: {} bytes", pdf_bytes.len());

    // Load PDF to get page count
    let doc = MupdfDocument::from_bytes(&pdf_bytes, "application/pdf")
        .map_err(|e| format!("Failed to open PDF with MuPDF: {}", e))?;

    let total_pages = doc
        .page_count()
        .map_err(|e| format!("Failed to get page count: {}", e))? as u32;

    let elapsed = start_time.elapsed();
    println!(
        "[Rust] PDF loaded: {} pages in {:.2}s",
        total_pages,
        elapsed.as_secs_f64()
    );

    // Store in global state
    let pdf_bytes_arc = Arc::new(pdf_bytes);
    let pdf_doc = PdfDocument {
        pdf_bytes: Arc::clone(&pdf_bytes_arc),
        total_pages,
        file_path: Some(file_path),
    };

    let mut doc_guard = PDF_DOCUMENT.write();
    *doc_guard = Some(pdf_doc);
    drop(doc_guard);

    println!("[Rust] PDF document stored in global state");

    // Start text extraction for search in background
    let pdf_bytes_clone = Arc::clone(&pdf_bytes_arc);
    tauri::async_runtime::spawn(async move {
        println!("[Rust] Starting background text extraction for search...");
        if let Err(e) = extract_text_for_search(&pdf_bytes_clone) {
            eprintln!("[Rust] Background text extraction failed: {}", e);
        } else {
            println!("[Rust] Background text extraction completed");
        }
    });

    Ok(PdfInfo { total_pages })
}

/// Render a single PDF page to PNG using MuPDF
#[tauri::command]
async fn render_page_mupdf(page_index: u32, scale: f32) -> Result<String, String> {
    println!(
        "[Rust] render_page_mupdf called for page {}, scale {}",
        page_index, scale
    );

    // Get PDF bytes from global state
    let pdf_bytes = {
        let doc_guard = PDF_DOCUMENT.read();
        let doc = doc_guard
            .as_ref()
            .ok_or("No PDF loaded. Call init_pdf_mupdf first.")?;

        if page_index < 1 || page_index > doc.total_pages {
            return Err(format!(
                "Invalid page number: {} (document has {} pages)",
                page_index, doc.total_pages
            ));
        }

        Arc::clone(&doc.pdf_bytes)
    };

    // Spawn blocking task for MuPDF rendering
    let image_data = tauri::async_runtime::spawn_blocking(move || -> Result<Vec<u8>, String> {
        // Load PDF with MuPDF (each thread loads independently)
        let doc = MupdfDocument::from_bytes(&pdf_bytes, "application/pdf")
            .map_err(|e| format!("Failed to open PDF with MuPDF: {}", e))?;

        // Load the page (MuPDF uses 0-based indexing)
        let page = doc
            .load_page((page_index - 1) as i32)
            .map_err(|e| format!("Failed to load page {}: {}", page_index, e))?;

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
            page_index,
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

/// Render multiple PDF pages in parallel using MuPDF
#[tauri::command]
async fn render_pages_parallel_mupdf(
    page_indexes: Vec<u32>,
    scale: f32,
) -> Result<HashMap<u32, String>, String> {
    println!(
        "[Rust] render_pages_parallel_mupdf called for {} pages at scale {}",
        page_indexes.len(),
        scale
    );

    if page_indexes.is_empty() {
        return Ok(HashMap::new());
    }

    let start_time = std::time::Instant::now();

    // Get PDF bytes and validate pages
    let pdf_bytes = {
        let doc_guard = PDF_DOCUMENT.read();
        let doc = doc_guard
            .as_ref()
            .ok_or("No PDF loaded. Call init_pdf_mupdf first.")?;

        // Validate all page numbers
        for &page_index in &page_indexes {
            if page_index < 1 || page_index > doc.total_pages {
                return Err(format!(
                    "Invalid page number: {} (document has {} pages)",
                    page_index, doc.total_pages
                ));
            }
        }

        Arc::clone(&doc.pdf_bytes)
    };

    println!("[Rust] Rendering pages: {:?}", page_indexes);

    // Render pages in parallel using all available CPU cores
    let results: Vec<(u32, Result<String, String>)> = page_indexes
        .par_iter()
        .map(|&page_index| {
            let pdf_bytes_clone = Arc::clone(&pdf_bytes);
            let result = render_page_sync(pdf_bytes_clone, page_index, scale);
            (page_index, result)
        })
        .collect();

    // Collect successful renders
    let mut image_map = HashMap::new();
    let mut errors = Vec::new();

    for (page_index, result) in results {
        match result {
            Ok(base64_image) => {
                image_map.insert(page_index, base64_image);
            }
            Err(e) => {
                errors.push(format!("Page {}: {}", page_index, e));
            }
        }
    }

    let elapsed = start_time.elapsed();
    println!(
        "[Rust] Rendered {} pages successfully in {:.2}s ({} errors)",
        image_map.len(),
        elapsed.as_secs_f64(),
        errors.len()
    );

    if !errors.is_empty() {
        eprintln!("[Rust] Rendering errors: {:?}", errors);
    }

    Ok(image_map)
}

/// Synchronous helper to render a single page (for parallel rendering)
fn render_page_sync(
    pdf_bytes: Arc<Vec<u8>>,
    page_index: u32,
    scale: f32,
) -> Result<String, String> {
    // Load PDF with MuPDF (each thread loads independently)
    let doc = MupdfDocument::from_bytes(&pdf_bytes, "application/pdf")
        .map_err(|e| format!("Failed to open PDF with MuPDF: {}", e))?;

    // Load the page (MuPDF uses 0-based indexing)
    let page = doc
        .load_page((page_index - 1) as i32)
        .map_err(|e| format!("Failed to load page {}: {}", page_index, e))?;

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

// ============================================================================
// TEXT EXTRACTION AND SEARCH
// ============================================================================

const PDFTOTEXT_FALLBACK_PATH: &str = r"C:\Program Files\Poppler\Library\bin\pdftotext.exe";

fn get_pdftotext_path() -> String {
    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(exe_dir) = exe_path.parent() {
            // Check external/poppler/pdftotext.exe
            let external_pdftotext = exe_dir
                .join("external")
                .join("poppler")
                .join("pdftotext.exe");
            if external_pdftotext.exists() {
                println!("[Rust] Found pdftotext at: {:?}", external_pdftotext);
                return external_pdftotext.to_string_lossy().to_string();
            }
        }
    }
    PDFTOTEXT_FALLBACK_PATH.to_string()
}

fn extract_text_with_pdftotext(pdf_bytes: &[u8]) -> Result<HashMap<u32, String>, String> {
    println!("[Rust] Extracting text with pdftotext...");

    let pdftotext_path = get_pdftotext_path();
    println!("[Rust] Using pdftotext at: {}", pdftotext_path);

    // Write PDF to temp file
    let temp_dir = std::env::temp_dir();
    let temp_pdf = temp_dir.join(format!("origami_temp_{}.pdf", std::process::id()));
    let temp_txt = temp_dir.join(format!("origami_temp_{}.txt", std::process::id()));

    std::fs::write(&temp_pdf, pdf_bytes).map_err(|e| format!("Failed to write temp PDF: {}", e))?;

    // Run pdftotext with hidden console window on Windows
    #[cfg(target_os = "windows")]
    let output = {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;

        Command::new(&pdftotext_path)
            .arg("-layout")
            .arg(&temp_pdf)
            .arg(&temp_txt)
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .map_err(|e| format!("Failed to run pdftotext: {}", e))?
    };

    #[cfg(not(target_os = "windows"))]
    let output = Command::new(&pdftotext_path)
        .arg("-layout")
        .arg(&temp_pdf)
        .arg(&temp_txt)
        .output()
        .map_err(|e| format!("Failed to run pdftotext: {}", e))?;

    // Clean up temp PDF
    let _ = std::fs::remove_file(&temp_pdf);

    if !output.status.success() {
        let _ = std::fs::remove_file(&temp_txt);
        return Err(format!(
            "pdftotext failed: {}",
            String::from_utf8_lossy(&output.stderr)
        ));
    }

    // Read extracted text
    let text = std::fs::read_to_string(&temp_txt)
        .map_err(|e| format!("Failed to read extracted text: {}", e))?;

    // Clean up temp text file
    let _ = std::fs::remove_file(&temp_txt);

    // pdftotext outputs all pages in one file, separated by form feed characters
    let pages: Vec<&str> = text.split('\x0C').collect();

    let mut page_texts = HashMap::new();
    for (i, page_text) in pages.iter().enumerate() {
        if !page_text.trim().is_empty() {
            let normalized = normalize_to_ascii(page_text);
            page_texts.insert((i + 1) as u32, normalized);
        }
    }

    println!(
        "[Rust] Extracted text from {} pages using pdftotext",
        page_texts.len()
    );

    Ok(page_texts)
}

fn extract_text_for_search(pdf_bytes: &[u8]) -> Result<(), String> {
    println!("[Rust] Starting text extraction for search...");

    // Check if extraction is already in progress
    {
        let mut in_progress = TEXT_EXTRACTION_IN_PROGRESS.write();
        if *in_progress {
            println!("[Rust] Text extraction already in progress, skipping");
            return Ok(());
        }
        *in_progress = true;
    }

    let start_time = std::time::Instant::now();

    // Try pdftotext first (faster)
    let page_texts = match extract_text_with_pdftotext(pdf_bytes) {
        Ok(texts) => texts,
        Err(e) => {
            println!(
                "[Rust] pdftotext failed: {}, falling back to pdf-extract",
                e
            );

            // Fall back to pdf-extract
            let mut page_texts = HashMap::new();
            let mut doc = Document::load_mem(pdf_bytes)
                .map_err(|e| format!("Failed to load PDF for text extraction: {}", e))?;

            // Decrypt if needed
            if doc.is_encrypted() {
                let _ = doc.decrypt("");
            }

            let pages = doc.get_pages();
            println!("[Rust] Extracting text from {} pages...", pages.len());

            for (page_num, _) in pages.iter() {
                let mut page_buffer = String::new();
                {
                    let mut output = PlainTextOutput::new(&mut page_buffer);
                    if let Err(e) = output_doc_page(&doc, &mut output, *page_num) {
                        println!(
                            "[Rust] Failed to extract text from page {}: {}",
                            page_num, e
                        );
                        continue;
                    }
                }

                if !page_buffer.trim().is_empty() {
                    let normalized = normalize_to_ascii(&page_buffer);
                    page_texts.insert(*page_num, normalized);
                }
            }

            println!(
                "[Rust] Extracted text from {} pages using pdf-extract",
                page_texts.len()
            );

            page_texts
        }
    };

    let elapsed = start_time.elapsed();
    println!(
        "[Rust] Text extraction completed in {:.2}s",
        elapsed.as_secs_f64()
    );

    // Store in cache
    let cache = PdfTextCache { pages: page_texts };
    let mut cache_guard = PDF_CACHE.write();
    *cache_guard = Some(cache);
    drop(cache_guard);

    // Mark extraction as complete
    let mut in_progress = TEXT_EXTRACTION_IN_PROGRESS.write();
    *in_progress = false;

    println!("[Rust] Text cache updated");

    Ok(())
}

/// Normalize text to ASCII for case-insensitive searching
fn normalize_to_ascii(text: &str) -> String {
    // Convert to lowercase and normalize whitespace
    let mut normalized = String::with_capacity(text.len());
    let mut prev_was_space = false;

    for c in text.chars() {
        let lower = c.to_lowercase().to_string();
        for lc in lower.chars() {
            if lc.is_whitespace() {
                if !prev_was_space {
                    normalized.push(' ');
                    prev_was_space = true;
                }
            } else if lc.is_ascii() {
                normalized.push(lc);
                prev_was_space = false;
            } else {
                // Convert common unicode chars to ASCII equivalents
                match lc {
                    'à'..='ä' | 'å' => normalized.push('a'),
                    'è'..='ë' => normalized.push('e'),
                    'ì'..='ï' => normalized.push('i'),
                    'ò'..='ö' => normalized.push('o'),
                    'ù'..='ü' => normalized.push('u'),
                    'ñ' => normalized.push('n'),
                    'ç' => normalized.push('c'),
                    _ => normalized.push('?'),
                }
                prev_was_space = false;
            }
        }
    }

    normalized
}

/// Load PDF text for searching (deprecated - text is now loaded automatically)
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

/// Check if search is ready
#[tauri::command]
fn is_search_ready() -> bool {
    let cache_guard = PDF_CACHE.read();
    cache_guard.is_some()
}

/// Search PDF for a query string
#[tauri::command]
fn search_pdf(query: String, options: Option<SearchOptions>) -> Result<SearchResults, String> {
    println!("[Rust] search_pdf called with query: '{}'", query);

    let options = options.unwrap_or_default();
    let max_results = options.max_results;

    // Normalize search query
    let normalized_query = normalize_to_ascii(&query);
    println!("[Rust] Normalized query: '{}'", normalized_query);

    if normalized_query.trim().is_empty() {
        return Ok(SearchResults {
            total: 0,
            pages: vec![],
            query,
        });
    }

    // Get cache
    let cache_guard = PDF_CACHE.read();
    let cache = cache_guard
        .as_ref()
        .ok_or("Text not loaded. Call load_pdf_text first.")?;

    let start_time = std::time::Instant::now();

    // Use memmem for fast substring search
    let needle = normalized_query.as_bytes();
    let finder = memmem::Finder::new(needle);

    // Search in parallel
    let matching_pages: Vec<u32> = cache
        .pages
        .par_iter()
        .filter_map(|(page_num, text)| {
            if finder.find(text.as_bytes()).is_some() {
                Some(*page_num)
            } else {
                None
            }
        })
        .collect();

    let elapsed = start_time.elapsed();
    println!(
        "[Rust] Search completed in {:.3}s, found {} matches",
        elapsed.as_secs_f64(),
        matching_pages.len()
    );

    // Sort pages and limit results
    let mut pages = matching_pages;
    pages.sort_unstable();

    let total = pages.len();
    if pages.len() > max_results {
        pages.truncate(max_results);
    }

    Ok(SearchResults {
        total,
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
        .ok_or("Text not loaded. Call load_pdf_text first.")?;

    cache
        .pages
        .get(&page)
        .cloned()
        .ok_or_else(|| format!("Page {} not found in cache", page))
}

/// Clear all cached data
#[tauri::command]
fn clear_pdf_cache() {
    println!("[Rust] Clearing all caches");
    let mut cache_guard = PDF_CACHE.write();
    *cache_guard = None;
    drop(cache_guard);

    let mut doc_guard = PDF_DOCUMENT.write();
    *doc_guard = None;
    drop(doc_guard);
}

#[tauri::command]
fn greet(name: &str) -> String {
    format!("Hello, {}! You've been greeted from Rust!", name)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            greet,
            init_pdf_mupdf,
            init_pdf_mupdf_from_path,
            render_page_mupdf,
            render_pages_parallel_mupdf,
            load_pdf_text,
            is_search_ready,
            search_pdf,
            get_page_text,
            clear_pdf_cache,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
