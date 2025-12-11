import { useEffect, useRef, useCallback, useMemo } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { renderPage, renderTextLayer } from '../utils/pdfHelpers';
import { cn } from '@/lib/utils';

// Number of pages to load in the viewport window (total pages = VIEWPORT_WINDOW * 2 + 1)
// With 16, we load up to 33 pages total (16 before + current + 16 after)
const VIEWPORT_WINDOW = 16;

// Estimated page dimensions for virtualization placeholders (will be updated per page after first render)
const ESTIMATED_PAGE_HEIGHT = 842; // A4 height in points
const ESTIMATED_PAGE_WIDTH = 595; // A4 width in points

interface PDFViewerProps {
  // Chunk-based document access
  getPageDocument: (page: number) => PDFDocumentProxy | null;
  getLocalPageNumber: (globalPage: number) => number;
  totalPages: number;
  // Navigation
  currentPage: number;
  scale: number;
  onPageChange?: (page: number) => void;
  // Scroll behavior - 'smooth' (default) or 'instant'
  scrollBehavior?: 'smooth' | 'instant';
  // Search - just highlight which page we're on
  currentSearchPage?: number | null;
  // Version counter that increments when new chunks are loaded
  chunkLoadVersion?: number;
}

interface PageRefs {
  canvas: HTMLCanvasElement | null;
  textLayer: HTMLDivElement | null;
  container: HTMLDivElement | null;
}

export function PDFViewer({
  getPageDocument,
  getLocalPageNumber,
  totalPages,
  currentPage,
  scale,
  onPageChange,
  scrollBehavior = 'smooth',
  currentSearchPage,
  chunkLoadVersion,
}: PDFViewerProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const pageRefs = useRef<Map<number, PageRefs>>(new Map());
  const isScrollingToPage = useRef(false);
  const renderedPages = useRef<Set<number>>(new Set());
  const lastScale = useRef<number>(scale);
  
  // Store actual page dimensions after first render for accurate placeholders
  const pageDimensions = useRef<Map<number, { width: number; height: number }>>(new Map());

  // Calculate which pages should be rendered based on current page and search target
  // This creates a sliding window of ~33 pages (16 before + current + 16 after)
  const pagesToRender = useMemo(() => {
    const start = Math.max(1, currentPage - VIEWPORT_WINDOW);
    const end = Math.min(totalPages, currentPage + VIEWPORT_WINDOW);
    const pages = new Set<number>();
    for (let i = start; i <= end; i++) {
      pages.add(i);
    }
    // Also include search target page if there are search matches
    if (currentSearchPage && currentSearchPage >= 1 && currentSearchPage <= totalPages) {
      pages.add(currentSearchPage);
    }
    return pages;
  }, [currentPage, totalPages, currentSearchPage]);
  
  // Pages that should have DOM elements (slightly larger window for smoother scrolling)
  const pagesInDOM = useMemo(() => {
    const buffer = 5; // Extra buffer pages for smoother scroll
    const start = Math.max(1, currentPage - VIEWPORT_WINDOW - buffer);
    const end = Math.min(totalPages, currentPage + VIEWPORT_WINDOW + buffer);
    const pages = new Set<number>();
    for (let i = start; i <= end; i++) {
      pages.add(i);
    }
    // Always include search target
    if (currentSearchPage && currentSearchPage >= 1 && currentSearchPage <= totalPages) {
      pages.add(currentSearchPage);
    }
    return pages;
  }, [currentPage, totalPages, currentSearchPage]);

  const renderTaskRefs = useRef<Map<number, any>>(new Map());

  // ...

  // Render a specific page using chunk-based document access
  const renderPageContent = useCallback(async (pageNum: number) => {
    // Get the document for this page's chunk
    const document = getPageDocument(pageNum);
    if (!document) {
      console.log(`[PDFViewer] No document available for page ${pageNum}`);
      return;
    }

    const refs = pageRefs.current.get(pageNum);
    if (!refs?.canvas || !refs?.textLayer) return;

    // Get the local page number within the chunk
    const localPageNum = getLocalPageNumber(pageNum);

    // Check for existing render task and cancel it
    if (renderTaskRefs.current.has(pageNum)) {
      try {
        renderTaskRefs.current.get(pageNum).cancel();
      } catch {
        // Ignore cancel errors
      }
      renderTaskRefs.current.delete(pageNum);
    }

    try {
      const renderTask = renderPage(document, localPageNum, refs.canvas, scale);
      renderTaskRefs.current.set(pageNum, renderTask);

      await renderTask.promise;
      renderTaskRefs.current.delete(pageNum);

      await renderTextLayer(document, localPageNum, refs.textLayer, scale);
      renderedPages.current.add(pageNum);
    } catch (error: unknown) {
      const err = error as { name?: string };
      if (err?.name !== 'RenderingCancelledException') {
        console.error(`Error rendering page ${pageNum}:`, error);
      }
    }
  }, [getPageDocument, getLocalPageNumber, scale]);

  // Reset rendered pages when totalPages changes (new document)
  useEffect(() => {
    renderedPages.current.clear();
  }, [totalPages]);

  // Render pages within the preload range when currentPage, scale, or chunks change
  useEffect(() => {
    if (totalPages === 0) return;

    // If scale changed, clear rendered pages to force re-render
    if (lastScale.current !== scale) {
      renderedPages.current.clear();
      lastScale.current = scale;
    }

    // Collect pages that need rendering
    const pagesToAttempt: number[] = [];
    pagesToRender.forEach((pageNum) => {
      if (!renderedPages.current.has(pageNum)) {
        pagesToAttempt.push(pageNum);
      }
    });

    // Attempt to render pages immediately
    pagesToAttempt.forEach((pageNum) => {
      renderPageContent(pageNum);
    });

    // Retry after a short delay for pages that failed (DOM refs might not be ready yet)
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    if (pagesToAttempt.length > 0) {
      retryTimer = setTimeout(() => {
        pagesToAttempt.forEach((pageNum) => {
          if (!renderedPages.current.has(pageNum)) {
            renderPageContent(pageNum);
          }
        });
      }, 50);
    }
    
    // Clean up pages outside the render window to free memory
    // But keep a larger window to avoid re-rendering during fast scrolling
    const cleanupWindow = VIEWPORT_WINDOW + 10;
    renderedPages.current.forEach((pageNum) => {
      if (Math.abs(pageNum - currentPage) > cleanupWindow && pageNum !== currentSearchPage) {
        // Clear the canvas to free memory
        const refs = pageRefs.current.get(pageNum);
        if (refs?.canvas) {
          const ctx = refs.canvas.getContext('2d');
          ctx?.clearRect(0, 0, refs.canvas.width, refs.canvas.height);
        }
        if (refs?.textLayer) {
          refs.textLayer.innerHTML = '';
        }
        renderedPages.current.delete(pageNum);
      }
    });

    return () => {
      if (retryTimer) clearTimeout(retryTimer);
    };
  }, [totalPages, currentPage, pagesToRender, scale, renderPageContent, currentSearchPage, chunkLoadVersion]);

  // Scroll to page when currentPage changes externally
  useEffect(() => {
    console.log('[PDFViewer] Scroll effect triggered, currentPage:', currentPage, 'behavior:', scrollBehavior);

    if (!containerRef.current || totalPages === 0) {
      console.log('[PDFViewer] No container or document, skipping scroll');
      return;
    }

    const refs = pageRefs.current.get(currentPage);
    console.log(`[PDFViewer] Page ${currentPage} container ref:`, refs?.container ? 'found' : 'not found');

    if (!refs?.container) {
      console.log('[PDFViewer] Container ref not found, will retry after rendering');
      // If page isn't rendered yet, wait a bit and try again
      const retryTimeout = setTimeout(() => {
        const retryRefs = pageRefs.current.get(currentPage);
        if (retryRefs?.container) {
          console.log('[PDFViewer] Retry: scrolling to page', currentPage);
          retryRefs.container.scrollIntoView({ behavior: scrollBehavior, block: 'start' });
        }
      }, 200);
      return () => clearTimeout(retryTimeout);
    }

    console.log('[PDFViewer] Scrolling to page', currentPage);
    isScrollingToPage.current = true;
    refs.container.scrollIntoView({ behavior: scrollBehavior, block: 'start' });

    // Reset flag after animation (use shorter time for instant scroll)
    setTimeout(() => {
      isScrollingToPage.current = false;
    }, scrollBehavior === 'instant' ? 100 : 500);
  }, [currentPage, totalPages, scrollBehavior]);

  // Handle scroll to determine current page
  const handleScroll = useCallback(() => {
    if (!containerRef.current || !onPageChange || isScrollingToPage.current) return;

    const container = containerRef.current;

    // Find which page is most visible
    let visiblePage = 1;
    let maxVisibleArea = 0;

    for (let i = 1; i <= totalPages; i++) {
      const refs = pageRefs.current.get(i);
      if (!refs?.container) continue;

      const rect = refs.container.getBoundingClientRect();
      const containerRect = container.getBoundingClientRect();

      const top = Math.max(rect.top, containerRect.top);
      const bottom = Math.min(rect.bottom, containerRect.bottom);
      const visibleHeight = Math.max(0, bottom - top);

      if (visibleHeight > maxVisibleArea) {
        maxVisibleArea = visibleHeight;
        visiblePage = i;
      }
    }

    onPageChange(visiblePage);
  }, [totalPages, onPageChange]);

  // Set up scroll listener
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    container.addEventListener('scroll', handleScroll);
    return () => container.removeEventListener('scroll', handleScroll);
  }, [handleScroll]);

  // Register page refs
  const setPageRef = useCallback((pageNum: number, type: 'canvas' | 'textLayer' | 'container', el: HTMLCanvasElement | HTMLDivElement | null) => {
    if (!pageRefs.current.has(pageNum)) {
      pageRefs.current.set(pageNum, { canvas: null, textLayer: null, container: null });
    }
    const refs = pageRefs.current.get(pageNum)!;
    if (type === 'canvas') refs.canvas = el as HTMLCanvasElement;
    else if (type === 'textLayer') refs.textLayer = el as HTMLDivElement;
    else refs.container = el as HTMLDivElement;
  }, []);

  if (!document) {
    return (
      <div className="flex-1 flex items-center justify-center bg-muted/20">
        <div className="text-center text-muted-foreground">
          <p className="text-lg font-medium">No PDF loaded</p>
          <p className="text-sm mt-1">Click the open button to select a file</p>
        </div>
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      className="flex-1 overflow-auto bg-muted/20"
    >
      <div className="flex flex-col items-center gap-2 p-4">
        {Array.from({ length: totalPages }, (_, i) => i + 1).map((pageNum) => {
          const isInDOM = pagesInDOM.has(pageNum);
          
          // Get dimensions from cache or use estimates
          const dims = pageDimensions.current.get(pageNum);
          const placeholderWidth = dims ? dims.width * scale : ESTIMATED_PAGE_WIDTH * scale;
          const placeholderHeight = dims ? dims.height * scale : ESTIMATED_PAGE_HEIGHT * scale;

          // Render placeholder for pages outside the DOM window
          if (!isInDOM) {
            return (
              <div
                key={pageNum}
                ref={(el) => setPageRef(pageNum, 'container', el)}
                className="relative"
                style={{
                  width: placeholderWidth,
                  height: placeholderHeight,
                  minHeight: placeholderHeight,
                }}
              >
                <div 
                  className="w-full h-full bg-muted/40 shadow-lg flex items-center justify-center"
                >
                  <span className="text-muted-foreground text-sm">Page {pageNum}</span>
                </div>
              </div>
            );
          }

          return (
            <div
              key={pageNum}
              ref={(el) => setPageRef(pageNum, 'container', el)}
              className="relative"
            >
              <div className={cn(
                "relative shadow-lg bg-white dark:bg-zinc-100 transition-shadow",
                currentPage === pageNum && "ring-2 ring-primary shadow-xl",
                currentSearchPage === pageNum && "ring-2 ring-orange-500"
              )}>
                <canvas
                  ref={(el) => {
                    setPageRef(pageNum, 'canvas', el);
                    // Store dimensions after canvas is sized
                    if (el && el.width > 0 && el.height > 0) {
                      pageDimensions.current.set(pageNum, { 
                        width: el.width / scale, 
                        height: el.height / scale 
                      });
                    }
                  }}
                  className="block"
                />
                <div
                  ref={(el) => setPageRef(pageNum, 'textLayer', el)}
                  className="absolute top-0 left-0 text-layer"
                  style={{
                    overflow: 'hidden',
                    opacity: 0.2,
                    lineHeight: 1.0,
                  }}
                />
              </div>
              <div className="absolute -bottom-1 left-1/2 -translate-x-1/2 bg-background/80 backdrop-blur-sm text-xs text-muted-foreground px-2 py-0.5 rounded">
                {pageNum}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
