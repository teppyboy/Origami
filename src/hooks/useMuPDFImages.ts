// Force rebuild - Last updated: 2024-12-13
import { useState, useCallback, useRef, useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";

interface ChunkInfo {
  total_pages: number;
  num_chunks: number;
  chunk_size: number;
  preload_threshold: number;
}

interface LoadedImage {
  pageNum: number;
  imageData: string; // base64-encoded PNG
  scale: number;
}

interface UseMuPDFImagesReturn {
  // State
  isLoading: boolean;
  error: string | null;
  chunkInfo: ChunkInfo | null;
  totalPages: number;
  imageLoadVersion: number;

  // Actions
  initializePDF: (file: File, filePath?: string) => Promise<void>;
  getPageImage: (page: number, scale: number) => string | null;
  updateCurrentPage: (page: number, scale: number) => void;
  clearCache: () => void;
}

const MAX_CACHED_IMAGES = 50; // Maximum images to keep in memory

/**
 * Hook for managing PDF rendering using MuPDF backend with multithreaded image loading
 */
export function useMuPDFImages(): UseMuPDFImagesReturn {
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [chunkInfo, setChunkInfo] = useState<ChunkInfo | null>(null);
  const [imageLoadVersion, setImageLoadVersion] = useState(0);

  // Cache for loaded images
  const loadedImages = useRef<Map<string, LoadedImage>>(new Map());
  const currentScale = useRef<number>(1.5);
  const isLoadingPage = useRef<Set<string>>(new Set());
  const loadingPromises = useRef<Map<string, Promise<string>>>(new Map());

  // Helper to generate cache key
  const getCacheKey = (page: number, scale: number): string => {
    return `${page}_${scale.toFixed(2)}`;
  };

  // Helper to get chunk for page
  const getChunkForPage = (page: number): number => {
    if (!chunkInfo || page === 0) return 0;
    return Math.floor((page - 1) / chunkInfo.chunk_size);
  };

  // Helper to get local page number within chunk
  const getLocalPageNumber = (globalPage: number): number => {
    if (!chunkInfo) return globalPage;
    const chunkIndex = getChunkForPage(globalPage);
    const chunkStart = chunkIndex * chunkInfo.chunk_size + 1;
    return globalPage - chunkStart + 1;
  };

  // Convert file to base64
  const fileToBase64 = async (file: File): Promise<string> => {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = reader.result as string;
        const base64 = result.split(",")[1];
        resolve(base64);
      };
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  };

  // Load a single page image
  const loadPageImage = useCallback(
    async (pageNum: number, scale: number): Promise<string> => {
      const cacheKey = getCacheKey(pageNum, scale);

      // Check if already loaded
      const cached = loadedImages.current.get(cacheKey);
      if (cached) {
        return cached.imageData;
      }

      // Check if already loading
      if (loadingPromises.current.has(cacheKey)) {
        return loadingPromises.current.get(cacheKey)!;
      }

      // Mark as loading
      isLoadingPage.current.add(cacheKey);

      // Create loading promise
      const loadPromise = (async () => {
        try {
          const chunkIndex = getChunkForPage(pageNum);
          const localPage = getLocalPageNumber(pageNum);

          console.log(
            `[useMuPDFImages] Loading page ${pageNum} (chunk ${chunkIndex}, local ${localPage}) at scale ${scale}`,
          );

          // Render page using MuPDF backend
          const renderArgs = {
            chunkIndex: chunkIndex,
            localPage: localPage,
            scale,
          };
          console.log(
            `[useMuPDFImages] Calling render_page_from_chunk_mupdf with:`,
            JSON.stringify(renderArgs),
          );
          const imageData = await invoke<string>(
            "render_page_from_chunk_mupdf",
            renderArgs,
          );

          // Cache the image
          loadedImages.current.set(cacheKey, {
            pageNum,
            imageData,
            scale,
          });

          console.log(`[useMuPDFImages] Page ${pageNum} loaded successfully`);

          return imageData;
        } catch (err) {
          console.error(
            `[useMuPDFImages] Failed to load page ${pageNum}:`,
            err,
          );
          throw err;
        } finally {
          isLoadingPage.current.delete(cacheKey);
          loadingPromises.current.delete(cacheKey);
        }
      })();

      loadingPromises.current.set(cacheKey, loadPromise);
      return loadPromise;
    },
    [chunkInfo],
  );

  // Load multiple pages in parallel
  const loadPagesParallel = useCallback(
    async (pageNumbers: number[], scale: number): Promise<void> => {
      if (pageNumbers.length === 0) return;

      console.log(
        `[useMuPDFImages] Loading ${pageNumbers.length} pages in parallel at scale ${scale}`,
      );

      const startTime = performance.now();

      // Filter out pages that are already loaded or loading
      const pagesToLoad = pageNumbers.filter((pageNum) => {
        const cacheKey = getCacheKey(pageNum, scale);
        return (
          !loadedImages.current.has(cacheKey) &&
          !isLoadingPage.current.has(cacheKey)
        );
      });

      if (pagesToLoad.length === 0) {
        console.log(
          "[useMuPDFImages] All requested pages already loaded/loading",
        );
        return;
      }

      console.log(
        `[useMuPDFImages] Actually loading ${pagesToLoad.length} pages:`,
        pagesToLoad,
      );

      try {
        // Use the parallel rendering command from backend
        const parallelArgs = {
          pageNumbers: pagesToLoad,
          scale,
        };
        console.log(
          "[useMuPDFImages] Calling render_pages_parallel_mupdf with:",
          JSON.stringify(parallelArgs),
        );
        const imageMap = await invoke<Record<number, string>>(
          "render_pages_parallel_mupdf",
          parallelArgs,
        );

        // Cache all loaded images
        for (const [pageNumStr, imageData] of Object.entries(imageMap)) {
          const pageNum = parseInt(pageNumStr, 10);
          const cacheKey = getCacheKey(pageNum, scale);

          loadedImages.current.set(cacheKey, {
            pageNum,
            imageData,
            scale,
          });
        }

        const loadTime = ((performance.now() - startTime) / 1000).toFixed(2);
        console.log(
          `[useMuPDFImages] Loaded ${Object.keys(imageMap).length} pages in ${loadTime}s`,
        );

        // Evict old images if cache is too large
        evictOldImages(pageNumbers[0]);

        // Trigger re-render
        setImageLoadVersion((v) => v + 1);
      } catch (err) {
        console.error(
          "[useMuPDFImages] Failed to load pages in parallel:",
          err,
        );
        throw err;
      }
    },
    [chunkInfo],
  );

  // Evict images that are far from current page
  const evictOldImages = (currentPage: number): void => {
    if (loadedImages.current.size <= MAX_CACHED_IMAGES) {
      return;
    }

    // Sort images by distance from current page
    const entries = Array.from(loadedImages.current.entries());
    entries.sort((a, b) => {
      const distA = Math.abs(a[1].pageNum - currentPage);
      const distB = Math.abs(b[1].pageNum - currentPage);
      return distB - distA; // Sort descending by distance
    });

    // Keep only the closest MAX_CACHED_IMAGES
    const toEvict = entries.slice(MAX_CACHED_IMAGES);

    if (toEvict.length > 0) {
      console.log(
        `[useMuPDFImages] Evicting ${toEvict.length} images from cache`,
      );
      for (const [key] of toEvict) {
        loadedImages.current.delete(key);
      }
    }
  };

  // Initialize PDF
  const initializePDF = useCallback(
    async (file: File, filePath?: string): Promise<void> => {
      // Guard: Don't initialize if file is invalid or empty
      if (!file || file.size === 0) {
        console.log(
          "[useMuPDFImages] Skipping initialization - invalid or empty file",
        );
        return;
      }

      console.log("[useMuPDFImages] Initializing PDF...");
      console.log("[useMuPDFImages] File size:", file.size, "bytes");
      console.log("[useMuPDFImages] File path:", filePath || "none");

      setIsLoading(true);
      setError(null);

      // Clear previous state
      loadedImages.current.clear();
      isLoadingPage.current.clear();
      loadingPromises.current.clear();

      try {
        let info: ChunkInfo;

        // Use file path if available (more efficient - avoids base64 encoding)
        if (filePath) {
          console.log("[useMuPDFImages] Using file path for direct loading");
          const args = {
            filePath: filePath,
          };
          console.log("[useMuPDFImages] ===== INVOKE ARGUMENTS DEBUG =====");
          console.log("[useMuPDFImages] Command: init_pdf_from_path");
          console.log("[useMuPDFImages] Arguments object:", args);
          console.log("[useMuPDFImages] Arguments JSON:", JSON.stringify(args));
          console.log(
            "[useMuPDFImages] Key 'filePath' exists:",
            "filePath" in args,
          );
          console.log("[useMuPDFImages] Value of filePath:", args.filePath);
          console.log("[useMuPDFImages] ===================================");
          info = await invoke<ChunkInfo>("init_pdf_from_path", args);
        } else {
          // Convert to base64 when no path is available (e.g., drag-drop, HTML input)
          console.log("[useMuPDFImages] Using base64 (no file path available)");
          const base64 = await fileToBase64(file);
          const base64Args = {
            pdfBase64: base64,
          };
          console.log("[useMuPDFImages] ===== INVOKE ARGUMENTS DEBUG =====");
          console.log("[useMuPDFImages] Command: init_pdf_chunks");
          console.log(
            "[useMuPDFImages] Key 'pdfBase64' exists:",
            "pdfBase64" in base64Args,
          );
          console.log("[useMuPDFImages] Base64 length:", base64.length);
          console.log("[useMuPDFImages] ===================================");
          info = await invoke<ChunkInfo>("init_pdf_chunks", base64Args);
        }

        // Validate that we received valid chunk info
        if (
          !info ||
          typeof info.total_pages !== "number" ||
          typeof info.num_chunks !== "number"
        ) {
          throw new Error(
            `Invalid chunk info received: ${JSON.stringify(info)}`,
          );
        }

        setChunkInfo(info);

        console.log(
          `[useMuPDFImages] ✅ PDF initialized successfully: ${info.total_pages} pages, ${info.num_chunks} chunks`,
        );
        console.log(
          `[useMuPDFImages] Chunk size: ${info.chunk_size}, Preload threshold: ${info.preload_threshold}`,
        );

        // Preload first few pages
        const preloadPages = Math.min(5, info.total_pages);
        const pagesToPreload = Array.from(
          { length: preloadPages },
          (_, i) => i + 1,
        );

        console.log(
          `[useMuPDFImages] Starting preload of first ${preloadPages} pages...`,
        );

        // Load first pages in parallel (non-blocking)
        loadPagesParallel(pagesToPreload, 1.5).catch((err) => {
          console.error("[useMuPDFImages] ❌ Failed to preload pages:", err);
        });

        setIsLoading(false);
        console.log(
          "[useMuPDFImages] ✅ Initialization complete, ready to render",
        );
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        console.error("[useMuPDFImages] Failed to initialize PDF:", err);
        setError(`Failed to load PDF: ${message}`);
        setIsLoading(false);
      }
    },
    [],
  );

  // Get page image (returns cached image or null if not loaded)
  const getPageImage = useCallback(
    (page: number, scale: number): string | null => {
      // Guard: Don't attempt to load if no PDF is initialized
      if (!chunkInfo) {
        return null;
      }

      const cacheKey = getCacheKey(page, scale);
      const cached = loadedImages.current.get(cacheKey);

      if (cached) {
        return cached.imageData;
      }

      // If not loaded, trigger load (non-blocking)
      if (!isLoadingPage.current.has(cacheKey)) {
        loadPageImage(page, scale).catch((err) => {
          console.error(`[useMuPDFImages] Failed to load page ${page}:`, err);
        });
      }

      return null;
    },
    [loadPageImage, chunkInfo],
  );

  // Update current page and preload surrounding pages
  const updateCurrentPage = useCallback(
    (page: number, scale: number): void => {
      if (!chunkInfo || page < 1 || page > chunkInfo.total_pages) {
        return;
      }

      currentScale.current = scale;

      // Define window of pages to load
      const LOAD_WINDOW = 10; // Load 10 pages before and after
      const startPage = Math.max(1, page - LOAD_WINDOW);
      const endPage = Math.min(chunkInfo.total_pages, page + LOAD_WINDOW);

      const pagesToLoad: number[] = [];
      for (let i = startPage; i <= endPage; i++) {
        const cacheKey = getCacheKey(i, scale);
        if (!loadedImages.current.has(cacheKey)) {
          pagesToLoad.push(i);
        }
      }

      if (pagesToLoad.length > 0) {
        console.log(
          `[useMuPDFImages] Preloading ${pagesToLoad.length} pages around page ${page}`,
        );
        loadPagesParallel(pagesToLoad, scale).catch((err) => {
          console.error("[useMuPDFImages] Failed to preload pages:", err);
        });
      }
    },
    [chunkInfo, loadPagesParallel],
  );

  // Clear cache
  const clearCache = useCallback(() => {
    console.log("[useMuPDFImages] Clearing cache");
    loadedImages.current.clear();
    isLoadingPage.current.clear();
    loadingPromises.current.clear();
    setChunkInfo(null);
    setImageLoadVersion(0);

    // Clear backend cache
    invoke("clear_pdf_cache").catch((err) => {
      console.error("[useMuPDFImages] Failed to clear backend cache:", err);
    });
  }, []);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      loadedImages.current.clear();
      isLoadingPage.current.clear();
      loadingPromises.current.clear();
    };
  }, []);

  return {
    isLoading,
    error,
    chunkInfo,
    totalPages: chunkInfo?.total_pages || 0,
    imageLoadVersion,
    initializePDF,
    getPageImage,
    updateCurrentPage,
    clearCache,
  };
}
