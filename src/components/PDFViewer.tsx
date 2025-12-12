import { useEffect, useRef, useCallback, useMemo } from "react";
import { cn } from "@/lib/utils";

// Number of pages to load in the viewport window (total pages = VIEWPORT_WINDOW * 2 + 1)
const VIEWPORT_WINDOW = 16;

// Estimated page dimensions for virtualization placeholders
const ESTIMATED_PAGE_HEIGHT = 842; // A4 height in points
const ESTIMATED_PAGE_WIDTH = 595; // A4 width in points

// Gap between pages in pixels (matches gap-2 = 0.5rem = 8px)
const PAGE_GAP = 8;

interface PDFViewerProps {
  // Image access
  getPageImage: (page: number, scale: number) => string | null;
  totalPages: number;
  // Navigation
  currentPage: number;
  scale: number;
  onPageChange?: (page: number) => void;
  // Scroll behavior - 'smooth' (default) or 'instant'
  scrollBehavior?: "smooth" | "instant";
  // Search - just highlight which page we're on
  currentSearchPage?: number | null;
  // Version counter that increments when new images are loaded
  imageLoadVersion?: number;
}

interface PageRefs {
  img: HTMLImageElement | null;
  container: HTMLDivElement | null;
}

export function PDFViewer({
  getPageImage,
  totalPages,
  currentPage,
  scale,
  onPageChange,
  scrollBehavior = "smooth",
  currentSearchPage,
  imageLoadVersion,
}: PDFViewerProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const pageRefs = useRef<Map<number, PageRefs>>(new Map());
  const isScrollingToPage = useRef(false);
  const loadedPages = useRef<Set<number>>(new Set());
  const lastScale = useRef<number>(scale);

  // Store actual page dimensions after first render for accurate placeholders
  const pageDimensions = useRef<Map<number, { width: number; height: number }>>(
    new Map(),
  );

  // Calculate which pages should be rendered based on current page and search target
  const pagesToRender = useMemo(() => {
    // Don't render any pages if no PDF is loaded
    if (totalPages === 0) return new Set<number>();

    const start = Math.max(1, currentPage - VIEWPORT_WINDOW);
    const end = Math.min(totalPages, currentPage + VIEWPORT_WINDOW);
    const pages = new Set<number>();
    for (let i = start; i <= end; i++) {
      pages.add(i);
    }
    // Also include search target page if there are search matches
    if (
      currentSearchPage &&
      currentSearchPage >= 1 &&
      currentSearchPage <= totalPages
    ) {
      pages.add(currentSearchPage);
    }
    return pages;
  }, [currentPage, totalPages, currentSearchPage]);

  // Pages that should have DOM elements (slightly larger window for smoother scrolling)
  const pagesInDOM = useMemo(() => {
    // Don't render any pages if no PDF is loaded
    if (totalPages === 0) return new Set<number>();

    const buffer = 5;
    const start = Math.max(1, currentPage - VIEWPORT_WINDOW - buffer);
    const end = Math.min(totalPages, currentPage + VIEWPORT_WINDOW + buffer);
    const pages = new Set<number>();
    for (let i = start; i <= end; i++) {
      pages.add(i);
    }
    // Always include search target
    if (
      currentSearchPage &&
      currentSearchPage >= 1 &&
      currentSearchPage <= totalPages
    ) {
      pages.add(currentSearchPage);
    }
    return pages;
  }, [currentPage, totalPages, currentSearchPage]);

  // Load page image
  const loadPageImage = useCallback(
    (pageNum: number): boolean => {
      const imageData = getPageImage(pageNum, scale);
      if (!imageData) {
        return false;
      }

      const refs = pageRefs.current.get(pageNum);
      if (!refs?.img) {
        return false;
      }

      // Skip if already loaded at this scale
      if (loadedPages.current.has(pageNum)) {
        return true;
      }

      try {
        // Set image source (base64-encoded PNG)
        refs.img.src = `data:image/png;base64,${imageData}`;
        loadedPages.current.add(pageNum);
        return true;
      } catch (error) {
        console.error(`Error loading page ${pageNum}:`, error);
        return false;
      }
    },
    [getPageImage, scale],
  );

  // Reset loaded pages when totalPages changes (new document)
  useEffect(() => {
    loadedPages.current.clear();
    pageDimensions.current.clear();
  }, [totalPages]);

  // Render effect - load images for visible pages
  useEffect(() => {
    if (totalPages === 0) return;

    console.log(
      `[PDFViewer] Render effect running: currentPage=${currentPage}, imageLoadVersion=${imageLoadVersion}, pagesToRender.size=${pagesToRender.size}`,
    );

    // If scale changed, clear loaded pages to force re-render
    if (lastScale.current !== scale) {
      loadedPages.current.clear();
      lastScale.current = scale;
      console.log("[PDFViewer] Scale changed, clearing loaded pages");
    }

    // Load images for all pages in render window
    const pagesToAttempt = Array.from(pagesToRender).filter(
      (page) => !loadedPages.current.has(page),
    );

    if (pagesToAttempt.length > 0) {
      console.log(
        `[PDFViewer] Pages to attempt loading: ${pagesToAttempt.length} pages, first few: ${pagesToAttempt.slice(0, 5).join(", ")}`,
      );
    }

    // Try to load all pages
    for (const pageNum of pagesToAttempt) {
      loadPageImage(pageNum);
    }
  }, [
    currentPage,
    pagesToRender,
    scale,
    totalPages,
    imageLoadVersion,
    loadPageImage,
  ]);

  // Scroll to current page
  useEffect(() => {
    console.log(
      "[PDFViewer] Scroll effect triggered, currentPage:",
      currentPage,
      "behavior:",
      scrollBehavior,
    );

    if (!containerRef.current || totalPages === 0) {
      console.log("[PDFViewer] No container or document, skipping scroll");
      return;
    }

    const refs = pageRefs.current.get(currentPage);
    console.log(
      `[PDFViewer] Page ${currentPage} container ref:`,
      refs?.container ? "found" : "not found",
    );

    if (!refs?.container) {
      console.log(
        "[PDFViewer] Container ref not found, will retry after rendering",
      );
      // If page isn't rendered yet, wait a bit and try again
      const retryTimeout = setTimeout(() => {
        const retryRefs = pageRefs.current.get(currentPage);
        if (retryRefs?.container) {
          console.log("[PDFViewer] Retry: scrolling to page", currentPage);
          retryRefs.container.scrollIntoView({
            behavior: scrollBehavior,
            block: "start",
          });
        }
      }, 100);
      return () => clearTimeout(retryTimeout);
    }

    console.log("[PDFViewer] Scrolling to page", currentPage);
    isScrollingToPage.current = true;
    refs.container.scrollIntoView({ behavior: scrollBehavior, block: "start" });

    // Reset flag after scroll completes
    const timeout = setTimeout(() => {
      isScrollingToPage.current = false;
    }, 1000);

    return () => clearTimeout(timeout);
  }, [currentPage, totalPages, scrollBehavior]);

  // Handle scroll events to update current page
  useEffect(() => {
    const container = containerRef.current;
    if (!container || !onPageChange) return;

    let scrollTimeout: number | undefined;

    const handleScroll = () => {
      // Debounce scroll events
      if (scrollTimeout) {
        clearTimeout(scrollTimeout);
      }

      scrollTimeout = window.setTimeout(() => {
        if (isScrollingToPage.current) {
          return;
        }

        // Find which page is currently most visible
        const containerRect = container.getBoundingClientRect();
        const containerTop = containerRect.top;
        const containerHeight = containerRect.height;
        const viewportCenter = containerTop + containerHeight / 2;

        let closestPage = currentPage;
        let closestDistance = Infinity;

        // Check each rendered page
        for (const pageNum of Array.from(pagesInDOM)) {
          const refs = pageRefs.current.get(pageNum);
          if (!refs?.container) continue;

          const pageRect = refs.container.getBoundingClientRect();
          const pageCenter = pageRect.top + pageRect.height / 2;
          const distance = Math.abs(pageCenter - viewportCenter);

          if (distance < closestDistance) {
            closestDistance = distance;
            closestPage = pageNum;
          }
        }

        if (closestPage !== currentPage) {
          onPageChange(closestPage);
        }
      }, 150);
    };

    container.addEventListener("scroll", handleScroll);
    return () => {
      container.removeEventListener("scroll", handleScroll);
      if (scrollTimeout) {
        clearTimeout(scrollTimeout);
      }
    };
  }, [currentPage, onPageChange, pagesInDOM]);

  // Calculate estimated page dimensions
  const getEstimatedDimensions = (pageNum: number) => {
    // Check if we have actual dimensions from a previous render
    const actual = pageDimensions.current.get(pageNum);
    if (actual) {
      return {
        width: actual.width * scale,
        height: actual.height * scale,
      };
    }

    // Use estimated dimensions
    return {
      width: ESTIMATED_PAGE_WIDTH * scale,
      height: ESTIMATED_PAGE_HEIGHT * scale,
    };
  };

  // Calculate total height and offsets for virtualization
  const pageOffsets = useMemo(() => {
    const offsets: number[] = [];
    let currentOffset = 0;

    for (let i = 1; i <= totalPages; i++) {
      offsets[i] = currentOffset;
      const dims = getEstimatedDimensions(i);
      currentOffset += dims.height + PAGE_GAP;
    }

    return offsets;
  }, [totalPages, scale, pageDimensions.current.size]);

  const totalHeight =
    pageOffsets[totalPages] + getEstimatedDimensions(totalPages).height;

  // Don't render viewer if no PDF is loaded
  if (totalPages === 0) {
    return (
      <div className="flex-1 overflow-auto bg-muted/30 flex items-center justify-center">
        <div className="text-center text-muted-foreground">
          <p className="text-lg">No PDF loaded</p>
          <p className="text-sm mt-2">Open a PDF file to get started</p>
        </div>
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      className="flex-1 overflow-auto bg-muted/30"
      style={{ position: "relative" }}
    >
      <div
        className="relative mx-auto"
        style={{
          height: `${totalHeight}px`,
          width: "fit-content",
          minWidth: "100%",
        }}
      >
        {Array.from({ length: totalPages }, (_, i) => i + 1).map((pageNum) => {
          const shouldRenderInDOM = pagesInDOM.has(pageNum);
          const dims = getEstimatedDimensions(pageNum);
          const offset = pageOffsets[pageNum];

          if (!shouldRenderInDOM) {
            // Just placeholder for spacing
            return null;
          }

          const isCurrentPage = pageNum === currentPage;
          const isSearchPage = pageNum === currentSearchPage;

          return (
            <div
              key={pageNum}
              ref={(el) => {
                const current = pageRefs.current.get(pageNum) || {
                  img: null,
                  container: null,
                };
                current.container = el;
                pageRefs.current.set(pageNum, current);
              }}
              className={cn(
                "mx-auto mb-2 shadow-lg border relative bg-white",
                isCurrentPage && "ring-2 ring-primary",
                isSearchPage && "ring-2 ring-yellow-400",
              )}
              style={{
                position: "absolute",
                top: `${offset}px`,
                left: "50%",
                transform: "translateX(-50%)",
                width: `${dims.width}px`,
                height: `${dims.height}px`,
              }}
            >
              <img
                ref={(el) => {
                  const current = pageRefs.current.get(pageNum) || {
                    img: null,
                    container: null,
                  };
                  current.img = el;
                  pageRefs.current.set(pageNum, current);
                }}
                alt={`Page ${pageNum}`}
                className="w-full h-full object-contain"
                onLoad={(e) => {
                  // Store actual dimensions for better virtualization
                  const img = e.currentTarget;
                  if (img.naturalWidth && img.naturalHeight) {
                    pageDimensions.current.set(pageNum, {
                      width: img.naturalWidth / scale,
                      height: img.naturalHeight / scale,
                    });
                  }
                }}
                style={{
                  display: loadedPages.current.has(pageNum) ? "block" : "none",
                }}
              />

              {!loadedPages.current.has(pageNum) && (
                <div className="absolute inset-0 flex items-center justify-center bg-muted/10">
                  <div className="text-center">
                    <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary mx-auto"></div>
                    <p className="mt-2 text-sm text-muted-foreground">
                      Loading page {pageNum}...
                    </p>
                  </div>
                </div>
              )}

              {/* Page number indicator */}
              <div className="absolute bottom-2 right-2 bg-black/60 text-white text-xs px-2 py-1 rounded">
                Page {pageNum}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
