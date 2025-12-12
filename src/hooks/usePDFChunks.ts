import { useState, useCallback, useRef, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { readFile } from '@tauri-apps/plugin-fs';
import { PDFiumDocument, initializePdfium } from '@/lib/pdfium';

// Helper: invoke with timeout
async function invokeWithTimeout<T>(
  cmd: string,
  args: Record<string, unknown>,
  timeoutMs: number
): Promise<T> {
  return new Promise((resolve, reject) => {
    let completed = false;
    
    const timeout = setTimeout(() => {
      if (!completed) {
        completed = true;
        reject(new Error(`Invoke '${cmd}' timed out after ${timeoutMs}ms`));
      }
    }, timeoutMs);
    
    invoke<T>(cmd, args)
      .then((result) => {
        if (!completed) {
          completed = true;
          clearTimeout(timeout);
          resolve(result);
        }
      })
      .catch((err) => {
        if (!completed) {
          completed = true;
          clearTimeout(timeout);
          reject(err);
        }
      });
  });
}

export interface ChunkInfo {
  totalPages: number;
  numChunks: number;
  chunkSize: number;
  preloadThreshold: number;
}

interface LoadedChunk {
  chunkIndex: number;
  document: PDFiumDocument;
  startPage: number;
  endPage: number;
}

interface UsePDFChunksReturn {
  // State
  isLoading: boolean;
  error: string | null;
  chunkInfo: ChunkInfo | null;
  totalPages: number;
  /** Increments whenever new chunks are loaded - use to trigger re-renders */
  chunkLoadVersion: number;
  
  // Actions
  initializePDF: (file: File, filePath?: string) => Promise<void>;
  getPageDocument: (page: number) => PDFiumDocument | null;
  getLocalPageNumber: (globalPage: number) => number;
  updateCurrentPage: (page: number) => void;
  cleanup: () => Promise<void>;
}

// Maximum chunks to keep in memory (matches backend MAX_CACHED_CHUNKS)
// Set to 8 for lower memory usage
const MAX_CACHED_CHUNKS_FRONTEND = 8;

/**
 * Evict chunks furthest from current chunk on the frontend
 * Keeps only MAX_CACHED_CHUNKS_FRONTEND nearest chunks in memory
 */
function evictDistantChunksFrontend(
  currentChunk: number,
  loadedChunks: Map<number, LoadedChunk>,
  maxChunks: number = MAX_CACHED_CHUNKS_FRONTEND
): void {
  if (loadedChunks.size <= maxChunks) return;

  // Sort chunk indices by distance from current chunk
  const indices = Array.from(loadedChunks.keys());
  indices.sort((a, b) => Math.abs(a - currentChunk) - Math.abs(b - currentChunk));

  // Evict chunks furthest from current
  const toEvict = indices.slice(maxChunks);
  for (const idx of toEvict) {
    const chunk = loadedChunks.get(idx);
    if (chunk) {
      console.log(`[usePDFChunks] Evicting chunk ${idx} (distance ${Math.abs(idx - currentChunk)} from current ${currentChunk})`);
      chunk.document.destroy();
      loadedChunks.delete(idx);
    }
  }
  
  console.log(`[usePDFChunks] Frontend cache now has ${loadedChunks.size} chunks`);
}

export function usePDFChunks(): UsePDFChunksReturn {
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [chunkInfo, setChunkInfo] = useState<ChunkInfo | null>(null);
  const [chunkLoadVersion, setChunkLoadVersion] = useState(0);
  
  // Store loaded chunks
  const loadedChunks = useRef<Map<number, LoadedChunk>>(new Map());
  const currentChunkIndex = useRef<number>(0);
  const isLoadingChunk = useRef<Set<number>>(new Set());
  const isBackgroundLoading = useRef<boolean>(false);
  
  // Track when loading started for each chunk (to detect stuck loads)
  const loadingStartTime = useRef<Map<number, number>>(new Map());
  
  // Maximum time a chunk load can run before we consider it stuck (IPC hung)
  // This should be slightly longer than the invoke timeout to catch truly stuck loads
  const MAX_LOAD_TIME_MS = 150000; // 2.5 minutes (invoke timeout is 2 min with 3 retries)
  
  // Track failed chunks with last attempt time for retry backoff
  const failedChunks = useRef<Map<number, { attempts: number; lastAttempt: number }>>(new Map());
  
  // Minimum time to wait before retrying a failed chunk (exponential backoff)
  const getRetryDelay = (attempts: number): number => {
    // 5s, 10s, 20s, 40s, 60s max
    return Math.min(5000 * Math.pow(2, attempts - 1), 60000);
  };
  
  // Store chunkInfo in ref to avoid callback recreation
  const chunkInfoRef = useRef<ChunkInfo | null>(null);
  chunkInfoRef.current = chunkInfo;

  // Convert file to base64
  const fileToBase64 = async (file: File): Promise<string> => {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = reader.result as string;
        // Remove data URL prefix (e.g., "data:application/pdf;base64,")
        const base64 = result.split(',')[1];
        resolve(base64);
      };
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  };

  // Get chunk index for a page (0-indexed chunk, 1-indexed page)
  const getChunkForPage = useCallback((page: number): number => {
    const info = chunkInfoRef.current;
    if (!info || page <= 0) return 0;
    return Math.floor((page - 1) / info.chunkSize);
  }, []); // No dependencies - uses ref

  // Get page range for a chunk
  const getChunkPageRange = useCallback((chunkIndex: number): { start: number; end: number } => {
    const info = chunkInfoRef.current;
    if (!info) return { start: 1, end: 1 };
    const start = chunkIndex * info.chunkSize + 1;
    const end = Math.min((chunkIndex + 1) * info.chunkSize, info.totalPages);
    return { start, end };
  }, []); // No dependencies - uses ref

  // Load a specific chunk
  const loadChunk = useCallback(async (chunkIndex: number): Promise<LoadedChunk | null> => {
    // Already loaded
    if (loadedChunks.current.has(chunkIndex)) {
      return loadedChunks.current.get(chunkIndex)!;
    }

    // Already loading - wait with timeout
    if (isLoadingChunk.current.has(chunkIndex)) {
      console.log(`[usePDFChunks] Chunk ${chunkIndex} already loading, waiting...`);
      return new Promise((resolve) => {
        let waitCount = 0;
        const maxWait = 120; // 120 * 500ms = 60 seconds max wait
        const checkInterval = setInterval(() => {
          waitCount++;
          if (loadedChunks.current.has(chunkIndex)) {
            console.log(`[usePDFChunks] Chunk ${chunkIndex} finished loading after ${waitCount * 500}ms wait`);
            clearInterval(checkInterval);
            resolve(loadedChunks.current.get(chunkIndex)!);
          } else if (!isLoadingChunk.current.has(chunkIndex)) {
            console.warn(`[usePDFChunks] Chunk ${chunkIndex} stopped loading but not in cache - load failed`);
            clearInterval(checkInterval);
            resolve(null);
          } else if (waitCount >= maxWait) {
            console.error(`[usePDFChunks] Timeout waiting for chunk ${chunkIndex} after ${maxWait * 500}ms`);
            clearInterval(checkInterval);
            // Force remove from loading set so it can be retried
            isLoadingChunk.current.delete(chunkIndex);
            loadingStartTime.current.delete(chunkIndex);
            resolve(null);
          }
        }, 500);
      });
    }

    isLoadingChunk.current.add(chunkIndex);
    loadingStartTime.current.set(chunkIndex, Date.now());

    try {
      console.log(`[usePDFChunks] Loading chunk ${chunkIndex}...`);
      
      let bytes: Uint8Array;
      
      // First, try file-based transfer for large chunks
      // This bypasses Tauri IPC size limits
      try {
        console.log(`[usePDFChunks] Trying file-based transfer for chunk ${chunkIndex}...`);
        const filePath = await invoke<string>('get_pdf_chunk_as_file', { chunkIndex });
        
        if (filePath && filePath.length > 0) {
          // Large chunk - read from file
          console.log(`[usePDFChunks] Chunk ${chunkIndex} is large, reading from file: ${filePath}`);
          bytes = await readFile(filePath);
          console.log(`[usePDFChunks] Chunk ${chunkIndex} read from file: ${bytes.length} bytes (${(bytes.length / 1024 / 1024).toFixed(2)} MB)`);
        } else {
          // Small chunk - use direct IPC transfer
          console.log(`[usePDFChunks] Chunk ${chunkIndex} is small, using direct IPC...`);
          const chunkBuffer = await invoke<ArrayBuffer>('get_pdf_chunk', { chunkIndex });
          bytes = new Uint8Array(chunkBuffer);
          console.log(`[usePDFChunks] Chunk ${chunkIndex} received via IPC: ${bytes.length} bytes`);
        }
      } catch (err) {
        // Fallback: try direct IPC (for backward compatibility or if file transfer fails)
        console.warn(`[usePDFChunks] File-based transfer failed for chunk ${chunkIndex}, trying direct IPC:`, err);
        
        const CHUNK_TIMEOUT_MS = 60000; // 1 minute timeout
        const chunkBuffer = await invokeWithTimeout<ArrayBuffer>(
          'get_pdf_chunk',
          { chunkIndex },
          CHUNK_TIMEOUT_MS
        );
        bytes = new Uint8Array(chunkBuffer);
        console.log(`[usePDFChunks] Chunk ${chunkIndex} received via fallback IPC: ${bytes.length} bytes`);
      }
      
      // Initialize PDFium if not already done
      await initializePdfium();
      
      // Load with PDFium
      console.log(`[usePDFChunks] Loading chunk ${chunkIndex} with PDFium...`);
      const startTime = performance.now();
      const document = await PDFiumDocument.load(bytes);
      const parseTime = ((performance.now() - startTime) / 1000).toFixed(2);
      console.log(`[usePDFChunks] Chunk ${chunkIndex} PDFium document created in ${parseTime}s, numPages: ${document.numPages}`);
      
      const { start, end } = getChunkPageRange(chunkIndex);
      const chunk: LoadedChunk = {
        chunkIndex,
        document,
        startPage: start,
        endPage: end,
      };
      
      loadedChunks.current.set(chunkIndex, chunk);
      console.log(`[usePDFChunks] Chunk ${chunkIndex} loaded and cached (pages ${start}-${end})`);
      
      // Clear from failed chunks if it was there
      failedChunks.current.delete(chunkIndex);
      
      // Notify that a new chunk is available
      console.log(`[usePDFChunks] Incrementing chunkLoadVersion for chunk ${chunkIndex}...`);
      setChunkLoadVersion(v => {
        console.log(`[usePDFChunks] chunkLoadVersion changing from ${v} to ${v + 1}`);
        return v + 1;
      });
      
      return chunk;
    } catch (err) {
      console.error(`[usePDFChunks] Failed to load chunk ${chunkIndex}:`, err);
      
      // Track failed chunk for retry backoff
      const existing = failedChunks.current.get(chunkIndex);
      failedChunks.current.set(chunkIndex, {
        attempts: (existing?.attempts ?? 0) + 1,
        lastAttempt: Date.now(),
      });
      console.log(`[usePDFChunks] Chunk ${chunkIndex} marked as failed (attempt ${failedChunks.current.get(chunkIndex)!.attempts})`);
      
      return null;
    } finally {
      isLoadingChunk.current.delete(chunkIndex);
      loadingStartTime.current.delete(chunkIndex);
    }
  }, [getChunkPageRange]);

  // Unload a chunk
  const unloadChunk = useCallback(async (chunkIndex: number) => {
    const chunk = loadedChunks.current.get(chunkIndex);
    if (chunk) {
      console.log(`[usePDFChunks] Unloading chunk ${chunkIndex}...`);
      chunk.document.destroy();
      loadedChunks.current.delete(chunkIndex);
      
      // Notify backend to free memory
      try {
        await invoke('unload_chunk', { chunkIndex });
      } catch (err) {
        console.error(`[usePDFChunks] Failed to unload chunk from backend:`, err);
      }
    }
  }, []);

  // Initialize PDF - send to backend for chunking
  // Uses file path for large files (>50MB) to avoid base64 overhead
  const initializePDF = useCallback(async (file: File, filePath?: string) => {
    setIsLoading(true);
    setError(null);
    
    // Stop any ongoing background loading
    isBackgroundLoading.current = false;
    
    // Cleanup previous
    for (const [index] of loadedChunks.current) {
      await unloadChunk(index);
    }
    loadedChunks.current.clear();

    try {
      console.log('[usePDFChunks] Initializing PDF...', file.size, 'bytes');
      
      let info: {
        total_pages: number;
        num_chunks: number;
        chunk_size: number;
        preload_threshold: number;
      };

      // Use file path for large files (>50MB) to avoid base64 memory overhead
      const LARGE_FILE_THRESHOLD = 50 * 1024 * 1024; // 50MB
      
      if (filePath && file.size > LARGE_FILE_THRESHOLD) {
        console.log('[usePDFChunks] Using file path for large file:', filePath);
        info = await invoke('init_pdf_from_path', { filePath });
      } else {
        // Convert to base64 for smaller files
        console.log('[usePDFChunks] Using base64 for file');
        const base64 = await fileToBase64(file);
        info = await invoke('init_pdf_chunks', { pdfBase64: base64 });
      }
      
      const chunkInfoData: ChunkInfo = {
        totalPages: info.total_pages,
        numChunks: info.num_chunks,
        chunkSize: info.chunk_size,
        preloadThreshold: info.preload_threshold,
      };
      
      setChunkInfo(chunkInfoData);
      console.log('[usePDFChunks] PDF initialized:', chunkInfoData);
      
      // Load the first chunk immediately
      await loadChunk(0);
      currentChunkIndex.current = 0;
      
      // Mark as ready immediately after chunk 0 loads - don't wait for preloading
      setIsLoading(false);
      console.log('[usePDFChunks] PDF ready for display with chunk 0');
      
      // Preload remaining chunks (up to MAX_CACHED_CHUNKS_FRONTEND - 1) in background
      const preloadCount = Math.min(MAX_CACHED_CHUNKS_FRONTEND - 1, chunkInfoData.numChunks - 1);
      if (preloadCount > 0) {
        console.log(`[usePDFChunks] Preloading ${preloadCount} nearby chunks in background...`);
        const preloadChunks = Array.from({ length: preloadCount }, (_, i) => i + 1);
        
        // Fire and forget - don't await
        (async () => {
          try {
            // Tauri 2.x returns Vec<u8> as ArrayBuffer in HashMap
            const chunkDataMap: Record<number, ArrayBuffer> = await invoke('get_pdf_chunks_parallel', { 
              chunkIndices: preloadChunks,
              currentChunk: 0
            });
            
            for (const [indexStr, chunkBuffer] of Object.entries(chunkDataMap)) {
              const chunkIndex = parseInt(indexStr, 10);
              if (loadedChunks.current.has(chunkIndex)) continue;
              
              const bytes = new Uint8Array(chunkBuffer);
              
              const document = await PDFiumDocument.load(bytes);
              const { start, end } = getChunkPageRange(chunkIndex);
              
              loadedChunks.current.set(chunkIndex, {
                chunkIndex,
                document,
                startPage: start,
                endPage: end,
              });
              console.log(`[usePDFChunks] Preloaded chunk ${chunkIndex} (pages ${start}-${end})`);
            }
            
            setChunkLoadVersion(v => v + 1);
          } catch (err) {
            console.error('[usePDFChunks] Failed to preload chunks:', err);
          }
        })();
      }
      
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setError(message);
      console.error('[usePDFChunks] Failed to initialize PDF:', err);
    } finally {
      setIsLoading(false);
    }
  }, [loadChunk, unloadChunk, getChunkPageRange]);

  // Get the PDFiumDocument for a specific global page
  // Returns null if chunk isn't loaded yet, and triggers a load
  const getPageDocument = useCallback((page: number): PDFiumDocument | null => {
    const chunkIndex = getChunkForPage(page);
    const chunk = loadedChunks.current.get(chunkIndex);
    
    if (!chunk) {
      // Chunk not loaded - check if we should trigger a load
      const isCurrentlyLoading = isLoadingChunk.current.has(chunkIndex);
      
      if (isCurrentlyLoading) {
        // Check if the load has been running too long (stuck)
        const startTime = loadingStartTime.current.get(chunkIndex);
        if (startTime && (Date.now() - startTime) > MAX_LOAD_TIME_MS) {
          console.warn(`[usePDFChunks] getPageDocument(${page}) - chunk ${chunkIndex} load appears stuck (${Math.round((Date.now() - startTime) / 1000)}s), forcing retry`);
          // Force clear the loading state to allow retry
          isLoadingChunk.current.delete(chunkIndex);
          loadingStartTime.current.delete(chunkIndex);
          // Fall through to trigger a new load
        } else {
          // Load is in progress and not stuck, just wait
          return null;
        }
      }
      
      // Check if this chunk previously failed and respect retry backoff
      const failedInfo = failedChunks.current.get(chunkIndex);
      if (failedInfo) {
        const timeSinceLastAttempt = Date.now() - failedInfo.lastAttempt;
        const retryDelay = getRetryDelay(failedInfo.attempts);
        
        if (timeSinceLastAttempt < retryDelay) {
          // Still in backoff period, don't retry yet
          return null;
        }
        console.log(`[usePDFChunks] getPageDocument(${page}) - chunk ${chunkIndex} failed ${failedInfo.attempts} times, retrying after ${retryDelay}ms backoff`);
      } else if (!isCurrentlyLoading) {
        console.log(`[usePDFChunks] getPageDocument(${page}) - chunk ${chunkIndex} not loaded, triggering load`);
      }
      loadChunk(chunkIndex);
      return null;
    }
    
    return chunk.document;
  }, [getChunkForPage, loadChunk]);

  // Convert global page number to local page number within chunk
  const getLocalPageNumber = useCallback((globalPage: number): number => {
    const info = chunkInfoRef.current;
    if (!info) return globalPage;
    const chunkIndex = getChunkForPage(globalPage);
    const chunkStart = chunkIndex * info.chunkSize + 1;
    return globalPage - chunkStart + 1;
  }, [getChunkForPage]); // Uses ref for chunkInfo

  // Update current page - handles preloading (no unloading - chunks stay loaded)
  const updateCurrentPage = useCallback(async (page: number) => {
    const info = chunkInfoRef.current;
    if (!info) return;

    const newChunkIndex = getChunkForPage(page);
    const { end } = getChunkPageRange(newChunkIndex);
    const pagesUntilEnd = end - page;

    // Check if we need to preload next chunk (in case background loading hasn't reached it yet)
    if (pagesUntilEnd <= info.preloadThreshold && newChunkIndex < info.numChunks - 1) {
      loadChunk(newChunkIndex + 1);
    }

    // Check if we need to preload previous chunk
    const { start } = getChunkPageRange(newChunkIndex);
    const pagesFromStart = page - start;
    if (pagesFromStart <= info.preloadThreshold && newChunkIndex > 0) {
      loadChunk(newChunkIndex - 1);
    }

    // If we've moved to a new chunk, ensure it's loaded
    if (newChunkIndex !== currentChunkIndex.current) {
      currentChunkIndex.current = newChunkIndex;
      await loadChunk(newChunkIndex);
      
      // Apply sliding window eviction on chunk change
      evictDistantChunksFrontend(newChunkIndex, loadedChunks.current);
    }
  }, [getChunkForPage, getChunkPageRange, loadChunk]); // Uses ref for chunkInfo

  // Cleanup
  const cleanup = useCallback(async () => {
    // Stop background loading
    isBackgroundLoading.current = false;
    
    for (const [index] of loadedChunks.current) {
      await unloadChunk(index);
    }
    loadedChunks.current.clear();
    setChunkInfo(null);
    
    try {
      await invoke('clear_pdf_cache');
    } catch (err) {
      console.error('[usePDFChunks] Failed to clear backend cache:', err);
    }
  }, [unloadChunk]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      cleanup();
    };
  }, [cleanup]);

  return {
    isLoading,
    error,
    chunkInfo,
    totalPages: chunkInfo?.totalPages ?? 0,
    chunkLoadVersion,
    initializePDF,
    getPageDocument,
    getLocalPageNumber,
    updateCurrentPage,
    cleanup,
  };
}
