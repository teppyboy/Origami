// Force rebuild - Last updated: 2024-12-13
import { useState, useCallback, useRef, useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";

interface PdfInfo {
  total_pages: number;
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
  pdfInfo: PdfInfo | null;
  totalPages: number;
  imageLoadVersion: number;

  // Actions
  initializePDF: (file: File, filePath?: string) => Promise<void>;
  getPageImage: (page: number, scale: number) => string | null;
  updateCurrentPage: (page: number, scale: number) => void;
  clearCache: () => void;
}

const MAX_CACHED_IMAGES = 200; // Maximum images to keep in memory (increased for better caching)
const PRELOAD_WINDOW = 16; // Load ±16 pages around current page

/**
 * Hook for managing PDF rendering using MuPDF backend
 * Loads entire PDF into MuPDF and renders pages on-demand
 */
export function useMuPDFImages(): UseMuPDFImagesReturn {
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pdfInfo, setPdfInfo] = useState<PdfInfo | null>(null);
  const [imageLoadVersion, setImageLoadVersion] = useState(0);

  // Cache for loaded images
  const loadedImages = useRef<Map<string, LoadedImage>>(new Map());
  const currentScale = useRef<number>(1.5);
  const isLoadingPage = useRef<Set<string>>(new Set());
  const loadingPromises = useRef<Map<string, Promise<string>>>(new Map());
  const abortControllerRef = useRef<AbortController | null>(null);

  // Helper to generate cache key
  const getCacheKey = (page: number, scale: number): string => {
    return `${page}_${scale.toFixed(2)}`;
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

      // Mark pages as loading
      pagesToLoad.forEach((pageNum) => {
        const cacheKey = getCacheKey(pageNum, scale);
        isLoadingPage.current.add(cacheKey);
      });

      try {
        // Use the parallel rendering command from backend
        const imageMap = await invoke<Record<number, string>>(
          "render_pages_parallel_mupdf",
          {
            pageIndexes: pagesToLoad,
            scale,
          },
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
        setImageLoadVersion((v) => {
          const newVersion = v + 1;
          console.log(
            `[useMuPDFImages] ✅ Incrementing imageLoadVersion: ${v} -> ${newVersion}`,
          );
          return newVersion;
        });
      } catch (err) {
        console.error(
          "[useMuPDFImages] Failed to load pages in parallel:",
          err,
        );
        throw err;
      } finally {
        // Clear loading flags
        pagesToLoad.forEach((pageNum) => {
          const cacheKey = getCacheKey(pageNum, scale);
          isLoadingPage.current.delete(cacheKey);
        });
      }
    },
    [pdfInfo],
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

      // Increment version to notify frontend that cache has changed
      setImageLoadVersion((v) => {
        const newVersion = v + 1;
        console.log(
          `[useMuPDFImages] Cache evicted, incrementing imageLoadVersion: ${v} -> ${newVersion}`,
        );
        return newVersion;
      });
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
        let info: PdfInfo;

        // Use file path if available (more efficient - avoids base64 encoding)
        if (filePath) {
          console.log("[useMuPDFImages] Using file path for direct loading");
          info = await invoke<PdfInfo>("init_pdf_mupdf_from_path", {
            filePath: filePath,
          });
        } else {
          // Convert to base64 when no path is available (e.g., drag-drop, HTML input)
          console.log("[useMuPDFImages] Using base64 (no file path available)");
          const base64 = await fileToBase64(file);
          info = await invoke<PdfInfo>("init_pdf_mupdf", {
            pdfBase64: base64,
          });
        }

        // Validate that we received valid PDF info
        if (!info || typeof info.total_pages !== "number") {
          throw new Error(`Invalid PDF info received: ${JSON.stringify(info)}`);
        }

        setPdfInfo(info);

        console.log(
          `[useMuPDFImages] ✅ PDF initialized successfully: ${info.total_pages} pages`,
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
      if (!pdfInfo) {
        return null;
      }

      const cacheKey = getCacheKey(page, scale);
      const cached = loadedImages.current.get(cacheKey);

      if (cached) {
        return cached.imageData;
      }

      // Don't trigger individual loads - let parallel loading handle it
      // Individual loads conflict with batch loading and prevent imageLoadVersion updates
      return null;
    },
    [pdfInfo],
  );

  // Update current page and preload surrounding pages
  const updateCurrentPage = useCallback(
    (page: number, scale: number): void => {
      if (!pdfInfo || page < 1 || page > pdfInfo.total_pages) {
        return;
      }

      currentScale.current = scale;

      // Define window of pages to load (current ± 16 pages)
      const startPage = Math.max(1, page - PRELOAD_WINDOW);
      const endPage = Math.min(pdfInfo.total_pages, page + PRELOAD_WINDOW);

      // Cancel any ongoing background loads
      if (abortControllerRef.current) {
        console.log("[useMuPDFImages] Canceling previous background load");
        abortControllerRef.current.abort();
        abortControllerRef.current = null;
      }

      const pagesToLoad: number[] = [];
      for (let i = startPage; i <= endPage; i++) {
        const cacheKey = getCacheKey(i, scale);
        if (!loadedImages.current.has(cacheKey)) {
          pagesToLoad.push(i);
        }
      }

      if (pagesToLoad.length > 0) {
        // Sort pages by priority: current page first, then radiate outward
        // Example: page 480 -> [480, 479, 481, 478, 482, 477, 483, ...]
        const sortedPages = pagesToLoad.sort((a, b) => {
          const distA = Math.abs(a - page);
          const distB = Math.abs(b - page);
          if (distA !== distB) {
            return distA - distB; // Closer pages first
          }
          // For same distance, prefer page before current page
          return a < page ? -1 : 1;
        });

        console.log(
          `[useMuPDFImages] Preloading ${sortedPages.length} pages around page ${page} (window: ${startPage}-${endPage})`,
        );

        // Load current page first for immediate display, then load the rest
        const currentPageInList = sortedPages.includes(page);
        if (currentPageInList) {
          // Load current page first
          console.log(
            `[useMuPDFImages] Loading current page ${page} first for immediate display`,
          );
          loadPagesParallel([page], scale)
            .then(() => {
              // Then load nearby pages in parallel (±16 pages)
              const remainingPages = sortedPages.filter((p) => p !== page);
              if (remainingPages.length > 0) {
                // Load closest 16 pages (±8 around current) to utilize CPU
                const nearbyPages = remainingPages.slice(0, 16);
                console.log(
                  `[useMuPDFImages] Loading ${nearbyPages.length} nearby pages in background`,
                );

                // Create new abort controller for background load
                abortControllerRef.current = new AbortController();
                return loadPagesParallel(nearbyPages, scale);
              }
            })
            .catch((err) => {
              if (err.name !== "AbortError") {
                console.error("[useMuPDFImages] Failed to preload pages:", err);
              }
            });
        } else {
          // Current page already loaded, just load nearby pages
          const nearbyPages = sortedPages.slice(0, 16);
          console.log(
            `[useMuPDFImages] Loading ${nearbyPages.length} nearby pages`,
          );
          loadPagesParallel(nearbyPages, scale).catch((err) => {
            console.error("[useMuPDFImages] Failed to preload pages:", err);
          });
        }
      }
    },
    [pdfInfo, loadPagesParallel],
  );

  // Clear cache
  const clearCache = useCallback(() => {
    console.log("[useMuPDFImages] Clearing cache");
    loadedImages.current.clear();
    isLoadingPage.current.clear();
    loadingPromises.current.clear();
    setPdfInfo(null);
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
    pdfInfo,
    totalPages: pdfInfo?.total_pages || 0,
    imageLoadVersion,
    initializePDF,
    getPageImage,
    updateCurrentPage,
    clearCache,
  };
}
