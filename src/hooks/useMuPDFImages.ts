// Force rebuild - Last updated: 2024-12-13
import { useState, useCallback, useRef, useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";

interface PdfInfo {
  total_pages: number;
}

interface LoadedImage {
  pageNum: number;
  imageData: string; // blob URL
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
  setSearchResultPages: (pages: number[]) => void;
}

const MAX_CACHED_IMAGES = 100; // Maximum images to keep in memory (balanced for performance)
const PRELOAD_WINDOW = 4; // Load ±4 pages around current page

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
  const currentPageRef = useRef<number>(1);
  const searchResultPagesRef = useRef<number[]>([]);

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
        // Use the parallel rendering command from backend (returns binary data)
        const imageMap = await invoke<Record<number, number[]>>(
          "render_pages_parallel_mupdf",
          {
            pageIndexes: pagesToLoad,
            scale,
          },
        );

        console.log("[useMuPDFImages] Raw imageMap:", imageMap);
        console.log("[useMuPDFImages] ImageMap keys:", Object.keys(imageMap));

        // Cache all loaded images - convert binary to blob URLs
        for (const [pageNumStr, imageBytes] of Object.entries(imageMap)) {
          const pageNum = parseInt(pageNumStr, 10);
          const cacheKey = getCacheKey(pageNum, scale);

          console.log(
            `[useMuPDFImages] Processing page ${pageNum}, bytes length:`,
            imageBytes?.length,
          );
          console.log(
            `[useMuPDFImages] First few bytes:`,
            imageBytes?.slice(0, 10),
          );

          // Convert number array to Uint8Array, then to Blob, then to URL
          const uint8Array = new Uint8Array(imageBytes);
          const blob = new Blob([uint8Array], { type: "image/png" });
          const blobUrl = URL.createObjectURL(blob);

          console.log(
            `[useMuPDFImages] Created blob URL for page ${pageNum}:`,
            blobUrl,
          );

          loadedImages.current.set(cacheKey, {
            pageNum,
            imageData: blobUrl,
            scale,
          });
        }

        const loadTime = ((performance.now() - startTime) / 1000).toFixed(2);
        console.log(
          `[useMuPDFImages] Loaded ${Object.keys(imageMap).length} pages in ${loadTime}s`,
        );

        // IMPORTANT: Evict old images BEFORE incrementing version
        // This ensures UI doesn't see images that will immediately be evicted
        evictOldImages(currentPageRef.current);

        // Trigger re-render - UI will now see stable cache state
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
  // Evict old images to prevent memory buildup
  const evictOldImages = (currentPage: number) => {
    // Define protected window around current page (don't evict these)
    const protectedWindow = PRELOAD_WINDOW; // ±4 pages
    const protectedStart = currentPage - protectedWindow;
    const protectedEnd = currentPage + protectedWindow;

    // Sort images by distance from current page
    const entries = Array.from(loadedImages.current.entries());

    // Separate protected and evictable images
    // NEVER evict the exact current page or pages within the protected window
    const protectedEntries = entries.filter(
      ([_, img]) =>
        img.pageNum >= protectedStart && img.pageNum <= protectedEnd,
    );
    const evictableEntries = entries.filter(
      ([_, img]) => img.pageNum < protectedStart || img.pageNum > protectedEnd,
    );

    // Calculate how many to keep and how many to evict
    const totalProtected = protectedEntries.length;
    const availableSlots = Math.max(0, MAX_CACHED_IMAGES - totalProtected);
    const toEvictCount = Math.max(0, evictableEntries.length - availableSlots);

    if (toEvictCount === 0 || evictableEntries.length === 0) {
      return;
    }

    // Sort evictable by distance (farthest first)
    evictableEntries.sort((a, b) => {
      const distA = Math.abs(a[1].pageNum - currentPage);
      const distB = Math.abs(b[1].pageNum - currentPage);
      return distB - distA; // Sort descending by distance
    });

    // Evict the farthest images - but double-check we're not evicting current page
    const toEvict = evictableEntries
      .slice(0, toEvictCount)
      .filter(([_, img]) => img.pageNum !== currentPage);

    if (toEvict.length > 0) {
      console.log(
        `[useMuPDFImages] Evicting ${toEvict.length} images from cache (current: ${currentPage}, protected: ${totalProtected}, evictable: ${evictableEntries.length}, keeping: ${availableSlots}, window: ${protectedStart}-${protectedEnd})`,
      );
      for (const [key, img] of toEvict) {
        // Revoke blob URL to free memory
        if (img.imageData.startsWith("blob:")) {
          URL.revokeObjectURL(img.imageData);
        }
        loadedImages.current.delete(key);
      }

      // Don't increment version here - it's already incremented by loadPagesParallel
      // Incrementing again causes double re-renders and thrashing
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

      // Clear previous state - revoke all blob URLs first
      loadedImages.current.forEach((img) => {
        if (img.imageData.startsWith("blob:")) {
          URL.revokeObjectURL(img.imageData);
        }
      });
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

      // Debug: Log cache misses for visible pages
      if (Math.abs(page - currentPageRef.current) <= 4) {
        console.log(
          `[useMuPDFImages] Cache miss for page ${page} at scale ${scale} (key: ${cacheKey}, cache size: ${loadedImages.current.size})`,
        );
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
      currentPageRef.current = page;

      // Aggressively clear far-away pages when navigating to a new location
      const currentCachedPages = Array.from(loadedImages.current.keys()).map(
        (key) => loadedImages.current.get(key)!.pageNum,
      );
      const farFromCurrent = currentCachedPages.some(
        (p) => Math.abs(p - page) > PRELOAD_WINDOW * 2,
      );

      if (farFromCurrent && loadedImages.current.size > MAX_CACHED_IMAGES / 2) {
        console.log(
          `[useMuPDFImages] Large navigation detected, aggressively evicting far pages before loading`,
        );
        evictOldImages(page);
      }

      // Define window of pages to load (current ± 4 pages)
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
        // Sort pages by priority:
        // 1. Current page first
        // 2. Search result pages (if any)
        // 3. Pages close to current page
        const sortedPages = pagesToLoad.sort((a, b) => {
          const isACurrent = a === page;
          const isBCurrent = b === page;
          if (isACurrent) return -1;
          if (isBCurrent) return 1;

          // Check if pages are in search results
          const isASearch = searchResultPagesRef.current.includes(a);
          const isBSearch = searchResultPagesRef.current.includes(b);
          if (isASearch && !isBSearch) return -1;
          if (!isASearch && isBSearch) return 1;

          // Both are search results or neither - sort by distance from current
          const distA = Math.abs(a - page);
          const distB = Math.abs(b - page);
          if (distA !== distB) {
            return distA - distB; // Closer pages first
          }
          // For same distance, prefer page before current page
          return a < page ? -1 : 1;
        });

        const searchInfo =
          searchResultPagesRef.current.length > 0
            ? `, search pages: [${searchResultPagesRef.current.slice(0, 5).join(", ")}${searchResultPagesRef.current.length > 5 ? "..." : ""}]`
            : "";
        console.log(
          `[useMuPDFImages] Preloading ${sortedPages.length} pages around page ${page} (window: ${startPage}-${endPage}${searchInfo})`,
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
              // Then load nearby pages in parallel (±4 pages)
              const remainingPages = sortedPages.filter((p) => p !== page);
              if (remainingPages.length > 0) {
                // Load closest 4 pages around current to utilize CPU
                const nearbyPages = remainingPages.slice(0, 4);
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
          const nearbyPages = sortedPages.slice(0, 4);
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

  // Set search result pages for prioritization
  const setSearchResultPages = useCallback((pages: number[]) => {
    console.log(
      `[useMuPDFImages] Setting search result pages for prioritization: ${pages.length} pages`,
    );
    searchResultPagesRef.current = pages;
  }, []);

  // Clear cache
  const clearCache = useCallback(() => {
    console.log("[useMuPDFImages] Clearing cache");
    // Revoke all blob URLs first
    loadedImages.current.forEach((img) => {
      if (img.imageData.startsWith("blob:")) {
        URL.revokeObjectURL(img.imageData);
      }
    });
    loadedImages.current.clear();
    isLoadingPage.current.clear();
    loadingPromises.current.clear();
    searchResultPagesRef.current = [];
    setPdfInfo(null);
    setImageLoadVersion(0);

    // Clear backend cache
    invoke("clear_pdf_cache").catch((err) => {
      console.error("Failed to clear backend PDF cache:", err);
    });
  }, []);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      // Revoke all blob URLs before unmounting
      loadedImages.current.forEach((img) => {
        if (img.imageData.startsWith("blob:")) {
          URL.revokeObjectURL(img.imageData);
        }
      });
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
    setSearchResultPages,
  };
}
