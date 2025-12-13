import { useEffect, useRef, useMemo, useState } from "react";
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
  const [loadedPages, setLoadedPages] = useState<Set<number>>(new Set());
  const lastScale = useRef<number>(scale);
  const [dimensionsVersion, setDimensionsVersion] = useState(0);

  // Mouse drag panning state
  const [isDragging, setIsDragging] = useState(false);
  const dragStart = useRef<{
    x: number;
    y: number;
    scrollLeft: number;
    scrollTop: number;
  } | null>(null);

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

  // Reset loaded pages when totalPages changes (new document)
  useEffect(() => {
    setLoadedPages(new Set());
    pageDimensions.current.clear();
  }, [totalPages]);

  // Render effect - load images for visible pages
  useEffect(() => {
    if (totalPages === 0) return;

    console.log(
      `[PDFViewer] Render effect running: currentPage=${currentPage}, imageLoadVersion=${imageLoadVersion}, pagesToRender.size=${pagesToRender.size}, loadedPages.size=${loadedPages.size}`,
    );

    // If scale changed, clear loaded pages to force re-render
    if (lastScale.current !== scale) {
      setLoadedPages(new Set());
      lastScale.current = scale;
      console.log("[PDFViewer] Scale changed, clearing loaded pages");
    }

    // Check all pages in render window and update loaded state
    const newLoadedPages = new Set<number>();
    let hasChanges = false;
    const pagesToCheck = Array.from(pagesToRender);

    console.log(
      `[PDFViewer] Checking ${pagesToCheck.length} pages for images. First page: ${pagesToCheck[0]}, includes currentPage ${currentPage}: ${pagesToCheck.includes(currentPage)}`,
    );

    for (const pageNum of pagesToCheck) {
      const alreadyLoaded = loadedPages.has(pageNum);
      const imageData = getPageImage(pageNum, scale);
      const refs = pageRefs.current.get(pageNum);

      console.log(
        `[PDFViewer] Page ${pageNum}: alreadyLoaded=${alreadyLoaded}, hasImageData=${!!imageData}, hasImgRef=${!!refs?.img}`,
      );

      // If image data is available, mark as loaded and set src

      if (imageData && refs?.img) {
        try {
          // Only set src if not already loaded or if it changed
          if (!alreadyLoaded) {
            console.log(
              `[PDFViewer] Setting img.src for page ${pageNum}, URL: ${imageData}`,
            );
            refs.img.src = imageData;
            console.log(`[PDFViewer] ✅ Page ${pageNum} loaded and displayed`);
            hasChanges = true;
          }
          newLoadedPages.add(pageNum);
        } catch (error) {
          console.error(`[PDFViewer] ❌ Error loading page ${pageNum}:`, error);
        }
      } else {
        // Image data not available - if it was previously loaded, it's been evicted
        if (alreadyLoaded) {
          console.log(
            `[PDFViewer] Page ${pageNum} - was loaded but now evicted from cache`,
          );
          hasChanges = true;
        } else if (!imageData) {
          console.log(
            `[PDFViewer] Page ${pageNum} - no image data available yet`,
          );
        } else if (!refs?.img) {
          console.log(`[PDFViewer] Page ${pageNum} - no img ref available yet`);
        }
      }
    }

    console.log(
      `[PDFViewer] Update complete: hasChanges=${hasChanges}, newLoadedPages.size=${newLoadedPages.size}, oldLoadedPages.size=${loadedPages.size}`,
    );

    // Update state if there are any changes (new pages loaded or pages evicted)
    if (hasChanges || newLoadedPages.size !== loadedPages.size) {
      console.log(
        `[PDFViewer] Updating loadedPages state from ${loadedPages.size} to ${newLoadedPages.size}`,
      );
      setLoadedPages(newLoadedPages);
    }
  }, [
    currentPage,
    pagesToRender,
    scale,
    totalPages,
    imageLoadVersion,
    getPageImage,
    loadedPages,
  ]);

  // Mouse drag panning handlers
  const handleMouseDown = (e: React.MouseEvent) => {
    if (!containerRef.current) return;

    // Only start drag on left mouse button
    if (e.button !== 0) return;

    setIsDragging(true);
    dragStart.current = {
      x: e.clientX,
      y: e.clientY,
      scrollLeft: containerRef.current.scrollLeft,
      scrollTop: containerRef.current.scrollTop,
    };

    // Prevent text selection while dragging
    e.preventDefault();
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    if (!isDragging || !dragStart.current || !containerRef.current) return;

    e.preventDefault();

    const deltaX = e.clientX - dragStart.current.x;
    const deltaY = e.clientY - dragStart.current.y;

    containerRef.current.scrollLeft = dragStart.current.scrollLeft - deltaX;
    containerRef.current.scrollTop = dragStart.current.scrollTop - deltaY;
  };

  const handleMouseUp = () => {
    setIsDragging(false);
    dragStart.current = null;
  };

  const handleMouseLeave = () => {
    // Stop dragging when mouse leaves the container
    if (isDragging) {
      setIsDragging(false);
      dragStart.current = null;
    }
  };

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
  }, [totalPages, scale, dimensionsVersion]);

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
      style={{
        position: "relative",
        cursor: isDragging ? "grabbing" : "grab",
        userSelect: isDragging ? "none" : "auto",
      }}
      onMouseDown={handleMouseDown}
      onMouseMove={handleMouseMove}
      onMouseUp={handleMouseUp}
      onMouseLeave={handleMouseLeave}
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
                className="w-full h-full object-contain pointer-events-none"
                draggable={false}
                onLoad={(e) => {
                  // Store actual dimensions for better virtualization
                  const img = e.currentTarget;
                  if (
                    img.naturalWidth &&
                    img.naturalHeight &&
                    containerRef.current
                  ) {
                    const oldDimensions = pageDimensions.current.get(pageNum);
                    const newDimensions = {
                      width: img.naturalWidth / scale,
                      height: img.naturalHeight / scale,
                    };

                    // Only update if dimensions actually changed
                    const dimensionsChanged =
                      !oldDimensions ||
                      oldDimensions.width !== newDimensions.width ||
                      oldDimensions.height !== newDimensions.height;

                    if (dimensionsChanged) {
                      // Save scroll position relative to current page before updating dimensions
                      const container = containerRef.current;
                      const currentPageRef = pageRefs.current.get(currentPage);
                      const scrollOffset = currentPageRef
                        ? container.scrollTop -
                          (currentPageRef.container?.offsetTop || 0)
                        : 0;

                      // Update dimensions
                      pageDimensions.current.set(pageNum, newDimensions);

                      // Trigger recalculation of offsets
                      setDimensionsVersion((v) => v + 1);

                      // Restore scroll position after dimensions update
                      requestAnimationFrame(() => {
                        const updatedPageRef =
                          pageRefs.current.get(currentPage);
                        if (updatedPageRef?.container) {
                          const newScrollTop =
                            updatedPageRef.container.offsetTop + scrollOffset;
                          container.scrollTop = newScrollTop;
                        }
                      });
                    }
                  }
                }}
                style={{
                  display: loadedPages.has(pageNum) ? "block" : "none",
                }}
              />

              {!loadedPages.has(pageNum) && (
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
