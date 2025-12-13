import { useEffect, useRef, useCallback, useState, useMemo } from "react";
import { cn } from "@/lib/utils";

// Number of pages to preload around current page
const PRELOAD_RANGE = 10;
// Estimated thumbnail height including padding (matches actual rendered height)
const THUMBNAIL_HEIGHT = 88; // 64px image + 8px py-2 padding + 16px gap for borders
// Virtualization buffer
const VIRTUAL_BUFFER = 10;
// How many thumbnails to render initially and per scroll
const INITIAL_RENDER_COUNT = 50;

interface SidebarProps {
  totalPages: number;
  getPageImage: (pageNum: number, scale: number) => string | null;
  currentPage: number;
  onPageSelect: (page: number) => void;
  isOpen: boolean;
  scale?: number; // Scale for thumbnails
  imageLoadVersion?: number; // Version counter that increments when new images are loaded
}

export function Sidebar({
  totalPages,
  getPageImage,
  currentPage,
  onPageSelect,
  isOpen,
  scale = 0.2,
  imageLoadVersion = 0,
}: SidebarProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const thumbnailRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const [loadedThumbnails, setLoadedThumbnails] = useState<Set<number>>(
    new Set(),
  );
  const [containerHeight, setContainerHeight] = useState(0);

  // Calculate which thumbnails should be visible based on scroll position
  const visibleRange = useMemo(() => {
    if (!containerHeight || containerHeight === 0) {
      console.log(
        `[Sidebar] Using default range, containerHeight: ${containerHeight}`,
      );
      return { start: 1, end: INITIAL_RENDER_COUNT };
    }

    const startIndex = Math.max(
      1,
      Math.floor(scrollTop / THUMBNAIL_HEIGHT) - VIRTUAL_BUFFER,
    );
    const endIndex = Math.min(
      totalPages,
      Math.ceil((scrollTop + containerHeight) / THUMBNAIL_HEIGHT) +
        VIRTUAL_BUFFER,
    );

    console.log(
      `[Sidebar] visibleRange calculated: start=${startIndex}, end=${endIndex}, scrollTop=${scrollTop}, containerHeight=${containerHeight}`,
    );

    return { start: startIndex, end: endIndex };
  }, [scrollTop, totalPages, containerHeight]);

  // Pages to render (visible + preload around current page)
  const pagesToRender = useMemo(() => {
    const pages = new Set<number>();

    // Add visible pages
    for (let i = visibleRange.start; i <= visibleRange.end; i++) {
      pages.add(i);
    }

    // Add pages around current page for preloading
    const preloadStart = Math.max(1, currentPage - PRELOAD_RANGE);
    const preloadEnd = Math.min(totalPages, currentPage + PRELOAD_RANGE);
    for (let i = preloadStart; i <= preloadEnd; i++) {
      pages.add(i);
    }

    const sorted = Array.from(pages).sort((a, b) => a - b);
    if (sorted.length > 0) {
      console.log(
        `[Sidebar] pagesToRender: ${sorted.length} pages (${sorted[0]}-${sorted[sorted.length - 1]}), currentPage=${currentPage}`,
      );
    }
    return sorted;
  }, [visibleRange, currentPage, totalPages]);

  // Handle scroll events
  const handleScroll = useCallback(() => {
    if (containerRef.current) {
      const newScrollTop = containerRef.current.scrollTop;
      console.log(`[Sidebar] Scroll event: scrollTop=${newScrollTop}`);
      setScrollTop(newScrollTop);
    }
  }, []);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) {
      console.log("[Sidebar] Container ref not available");
      return;
    }

    // Use requestAnimationFrame to ensure DOM is ready
    const updateHeight = () => {
      const height = container.clientHeight;
      console.log(`[Sidebar] Container height measured: ${height}`);
      if (height > 0) {
        setContainerHeight(height);
      }
    };

    // Try immediately
    updateHeight();

    // Try again after a short delay if height is 0
    const timeoutId = setTimeout(updateHeight, 100);

    container.addEventListener("scroll", handleScroll);

    // Update container height on resize
    const resizeObserver = new ResizeObserver(() => {
      const height = container.clientHeight;
      console.log(`[Sidebar] Container resized: ${height}`);
      if (height > 0) {
        setContainerHeight(height);
      }
    });
    resizeObserver.observe(container);

    return () => {
      clearTimeout(timeoutId);
      container.removeEventListener("scroll", handleScroll);
      resizeObserver.disconnect();
    };
  }, [handleScroll]);

  // Scroll to current page thumbnail
  useEffect(() => {
    if (!isOpen) return;

    const thumbnailEl = thumbnailRefs.current.get(currentPage);
    if (thumbnailEl && containerRef.current) {
      const containerRect = containerRef.current.getBoundingClientRect();
      const thumbnailRect = thumbnailEl.getBoundingClientRect();

      // Check if thumbnail is out of view
      if (
        thumbnailRect.top < containerRect.top ||
        thumbnailRect.bottom > containerRect.bottom
      ) {
        thumbnailEl.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    }
  }, [currentPage, isOpen]);

  // Update loaded thumbnails when images become available
  useEffect(() => {
    // Don't try to load thumbnails if no PDF is loaded
    if (totalPages === 0) return;

    console.log(
      `[Sidebar] Checking for loaded thumbnails (imageLoadVersion: ${imageLoadVersion})`,
    );

    const newLoadedPages = new Set<number>();
    pagesToRender.forEach((pageNum) => {
      const imageData = getPageImage(pageNum, scale);
      if (imageData) {
        newLoadedPages.add(pageNum);
      }
    });

    if (newLoadedPages.size > 0) {
      setLoadedThumbnails(newLoadedPages);
      console.log(
        `[Sidebar] Updated loaded thumbnails: ${newLoadedPages.size} pages`,
      );
    }
  }, [pagesToRender, getPageImage, scale, totalPages, imageLoadVersion]);

  // Clear loaded thumbnails when scale changes
  useEffect(() => {
    setLoadedThumbnails(new Set());
  }, [scale]);

  if (!isOpen) return null;

  // Don't render sidebar if no PDF is loaded
  if (totalPages === 0) return null;

  return (
    <div
      ref={containerRef}
      className="w-56 border-r border-border bg-background overflow-y-auto"
      style={{ maxHeight: "100%" }}
    >
      <div
        className="relative"
        style={{ height: `${totalPages * THUMBNAIL_HEIGHT}px` }}
      >
        {pagesToRender.map((pageNum) => {
          const isCurrentPage = pageNum === currentPage;
          const isLoaded = loadedThumbnails.has(pageNum);
          const imageData = isLoaded ? getPageImage(pageNum, scale) : null;
          const topOffset = (pageNum - 1) * THUMBNAIL_HEIGHT;

          return (
            <div
              key={pageNum}
              ref={(el) => {
                if (el) {
                  thumbnailRefs.current.set(pageNum, el);
                } else {
                  thumbnailRefs.current.delete(pageNum);
                }
              }}
              className={cn(
                "absolute left-0 right-0 flex items-center gap-3 cursor-pointer px-3 py-2 transition-colors border-l-4",
                isCurrentPage
                  ? "bg-accent border-l-primary"
                  : "border-l-transparent hover:bg-accent/50",
              )}
              onClick={() => onPageSelect(pageNum)}
              style={{
                top: `${topOffset}px`,
                height: `${THUMBNAIL_HEIGHT}px`,
              }}
            >
              <div className="relative w-12 h-16 flex-shrink-0 flex items-center justify-center bg-muted border border-border rounded">
                {imageData ? (
                  <img
                    src={`data:image/png;base64,${imageData}`}
                    alt={`Page ${pageNum}`}
                    className="max-w-full max-h-full object-contain"
                    loading="lazy"
                  />
                ) : (
                  <div className="flex items-center justify-center h-full">
                    <div className="animate-spin rounded-full h-3 w-3 border-b-2 border-primary"></div>
                  </div>
                )}
              </div>
              <div className="flex-1 text-sm font-medium text-foreground">
                Page {pageNum}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
