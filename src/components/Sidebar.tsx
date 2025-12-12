import { useEffect, useRef, useCallback, useState, useMemo } from "react";
import { cn } from "@/lib/utils";

// Number of pages to preload around current page
const PRELOAD_RANGE = 10;
// Estimated thumbnail height including padding
const THUMBNAIL_HEIGHT = 120;
// Virtualization buffer
const VIRTUAL_BUFFER = 5;

interface SidebarProps {
  totalPages: number;
  getPageImage: (pageNum: number, scale: number) => string | null;
  currentPage: number;
  onPageSelect: (page: number) => void;
  isOpen: boolean;
  scale?: number; // Scale for thumbnails
}

export function Sidebar({
  totalPages,
  getPageImage,
  currentPage,
  onPageSelect,
  isOpen,
  scale = 0.2,
}: SidebarProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const thumbnailRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const loadedThumbnails = useRef<Set<number>>(new Set());

  // Calculate which thumbnails should be visible based on scroll position
  const visibleRange = useMemo(() => {
    if (!containerRef.current) return { start: 1, end: 10 };

    const containerHeight = containerRef.current.clientHeight;
    const startIndex = Math.max(
      1,
      Math.floor(scrollTop / THUMBNAIL_HEIGHT) - VIRTUAL_BUFFER,
    );
    const endIndex = Math.min(
      totalPages,
      Math.ceil((scrollTop + containerHeight) / THUMBNAIL_HEIGHT) +
        VIRTUAL_BUFFER,
    );

    return { start: startIndex, end: endIndex };
  }, [scrollTop, totalPages]);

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

    return Array.from(pages).sort((a, b) => a - b);
  }, [visibleRange, currentPage, totalPages]);

  // Handle scroll events
  const handleScroll = useCallback(() => {
    if (containerRef.current) {
      setScrollTop(containerRef.current.scrollTop);
    }
  }, []);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    container.addEventListener("scroll", handleScroll);
    return () => container.removeEventListener("scroll", handleScroll);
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

  // Load thumbnail image
  const loadThumbnail = useCallback(
    (pageNum: number) => {
      if (loadedThumbnails.current.has(pageNum)) {
        return true;
      }

      const imageData = getPageImage(pageNum, scale);
      if (imageData) {
        loadedThumbnails.current.add(pageNum);
        return true;
      }

      return false;
    },
    [getPageImage, scale],
  );

  // Load thumbnails for visible pages
  useEffect(() => {
    // Don't try to load thumbnails if no PDF is loaded
    if (totalPages === 0) return;

    pagesToRender.forEach((pageNum) => {
      loadThumbnail(pageNum);
    });
  }, [pagesToRender, loadThumbnail, totalPages]);

  // Clear loaded thumbnails when scale changes
  useEffect(() => {
    loadedThumbnails.current.clear();
  }, [scale]);

  if (!isOpen) return null;

  // Don't render sidebar if no PDF is loaded
  if (totalPages === 0) return null;

  return (
    <div
      ref={containerRef}
      className="w-48 border-r border-border bg-muted/30 overflow-y-auto"
      style={{ maxHeight: "100%" }}
    >
      <div
        className="flex flex-col gap-2 p-2"
        style={{ height: `${totalPages * THUMBNAIL_HEIGHT}px` }}
      >
        {Array.from({ length: totalPages }, (_, i) => i + 1).map((pageNum) => {
          const shouldRender = pagesToRender.includes(pageNum);
          const isCurrentPage = pageNum === currentPage;
          const isLoaded = loadedThumbnails.current.has(pageNum);
          const imageData = isLoaded ? getPageImage(pageNum, scale) : null;

          if (!shouldRender) {
            // Placeholder for virtualization
            return (
              <div
                key={pageNum}
                style={{
                  height: `${THUMBNAIL_HEIGHT - 8}px`,
                  minHeight: `${THUMBNAIL_HEIGHT - 8}px`,
                }}
              />
            );
          }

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
                "flex flex-col items-center cursor-pointer rounded border-2 p-1 transition-colors bg-white hover:bg-accent",
                isCurrentPage
                  ? "border-primary ring-2 ring-primary"
                  : "border-transparent",
              )}
              onClick={() => onPageSelect(pageNum)}
              style={{
                minHeight: `${THUMBNAIL_HEIGHT - 8}px`,
              }}
            >
              <div className="relative w-full flex items-center justify-center flex-1 bg-muted/20">
                {imageData ? (
                  <img
                    src={`data:image/png;base64,${imageData}`}
                    alt={`Page ${pageNum}`}
                    className="max-w-full max-h-full object-contain"
                    loading="lazy"
                  />
                ) : (
                  <div className="flex items-center justify-center h-full">
                    <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-primary"></div>
                  </div>
                )}
              </div>
              <div className="text-xs text-center text-muted-foreground mt-1">
                {pageNum}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
