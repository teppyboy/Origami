import { useEffect, useRef, useCallback, useMemo } from 'react';
import type { PDFiumDocument } from '@/lib/pdfium';
import { renderPage, renderTextLayer } from '../utils/pdfHelpers';
import { cn } from '@/lib/utils';

// Number of pages to load in the viewport window (total pages = VIEWPORT_WINDOW * 2 + 1)
// With 16, we load up to 33 pages total (16 before + current + 16 after)
const VIEWPORT_WINDOW = 16;

// Estimated page dimensions for virtualization placeholders (will be updated per page after first render)
const ESTIMATED_PAGE_HEIGHT = 842; // A4 height in points
const ESTIMATED_PAGE_WIDTH = 595; // A4 width in points

// Gap between pages in pixels (matches gap-2 = 0.5rem = 8px)
const PAGE_GAP = 8;

interface PDFViewerProps {
  // Chunk-based document access
  getPageDocument: (page: number) => PDFiumDocument | null;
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
  // Track pages that are currently being rendered to avoid conflicts
  const renderingInProgress = useRef<Set<number>>(new Set());

  // Render a specific page using chunk-based document access
  const renderPageContent = useCallback(async (pageNum: number): Promise<boolean> => {
    // Get the document for this page's chunk
    const document = getPageDocument(pageNum);
    if (!document) {
      // Document not available yet - will retry when chunkLoadVersion changes
      return false;
    }

    const refs = pageRefs.current.get(pageNum);
    if (!refs?.canvas || !refs?.textLayer) {
      // DOM not ready yet
      return false;
    }
    
    // Skip if already rendered or currently rendering
    if (renderedPages.current.has(pageNum)) {
      return true;
    }
    
    if (renderingInProgress.current.has(pageNum)) {
      // Already rendering this page, don't start another render
      return false;
    }

    // Get the local page number within the chunk
    const localPageNum = getLocalPageNumber(pageNum);

    // Cancel any existing render task for this page
    if (renderTaskRefs.current.has(pageNum)) {
      try {
        renderTaskRefs.current.get(pageNum).cancel();
      } catch {
        // Ignore cancel errors
      }
      renderTaskRefs.current.delete(pageNum);
    }

    renderingInProgress.current.add(pageNum);

    try {
      const renderTask = renderPage(document, localPageNum, refs.canvas, scale);
      renderTaskRefs.current.set(pageNum, renderTask);

      await renderTask.promise;
      renderTaskRefs.current.delete(pageNum);

      await renderTextLayer(document, localPageNum, refs.textLayer, scale);
      renderedPages.current.add(pageNum);
      return true;
    } catch (error: unknown) {
      const err = error as { name?: string };
      if (err?.name !== 'RenderingCancelledException') {
        console.error(`Error rendering page ${pageNum}:`, error);
      }
      return false;
    } finally {
      renderingInProgress.current.delete(pageNum);
    }
  }, [getPageDocument, getLocalPageNumber, scale]);

  // Reset rendered pages when totalPages changes (new document)
  useEffect(() => {
    renderedPages.current.clear();
  }, [totalPages]);

  // Render pages within the preload range when currentPage, scale, or chunks change
  useEffect(() => {
    if (totalPages === 0) return;
    
    let isCancelled = false;

    console.log(`[PDFViewer] Render effect running: currentPage=${currentPage}, chunkLoadVersion=${chunkLoadVersion}, pagesToRender.size=${pagesToRender.size}`);

    // If scale changed, clear rendered pages to force re-render
    if (lastScale.current !== scale) {
      renderedPages.current.clear();
      lastScale.current = scale;
    }

    // Collect pages that need rendering
    const pagesToAttempt: number[] = [];
    pagesToRender.forEach((pageNum) => {
      if (!renderedPages.current.has(pageNum) && !renderingInProgress.current.has(pageNum)) {
        pagesToAttempt.push(pageNum);
      }
    });

    if (pagesToAttempt.length > 0) {
      console.log(`[PDFViewer] Pages to attempt rendering: ${pagesToAttempt.length} pages, first few: ${pagesToAttempt.slice(0, 5).join(', ')}`);
    }

    // Attempt to render pages immediately
    pagesToAttempt.forEach((pageNum) => {
      renderPageContent(pageNum);
    });

    // Set up polling retry for pages waiting for chunks to load
    // This handles the case where chunkLoadVersion hasn't updated yet
    // Use longer timeout since chunk loading can take several minutes for large chunks
    let retryCount = 0;
    const maxRetries = 300; // 300 * 1000ms = 5 minutes max wait (matches chunk load timeout)
    
    const pollForChunks = () => {
      if (isCancelled) return;
      
      const stillPending: number[] = [];
      pagesToAttempt.forEach((pageNum) => {
        if (!renderedPages.current.has(pageNum) && !renderingInProgress.current.has(pageNum)) {
          stillPending.push(pageNum);
        }
      });
      
      if (stillPending.length > 0 && retryCount < maxRetries) {
        retryCount++;
        if (retryCount % 10 === 0) { // Log every ~10 seconds
          console.log(`[PDFViewer] Still waiting for ${stillPending.length} pages to render (attempt ${retryCount}/${maxRetries}, ${(maxRetries - retryCount)}s remaining)`);
        }
        
        // Try to render each pending page - this will trigger chunk loading if needed
        stillPending.forEach((pageNum) => {
          renderPageContent(pageNum);
        });
        
        setTimeout(pollForChunks, 1000);
      } else if (stillPending.length > 0) {
        console.warn(`[PDFViewer] Gave up waiting for ${stillPending.length} pages after ${maxRetries} seconds`);
      }
    };
    
    // Start polling after initial attempt
    if (pagesToAttempt.length > 0) {
      setTimeout(pollForChunks, 200);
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
      isCancelled = true;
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
    const scrollTop = container.scrollTop;
    
    // Quick approximation: assume all pages have similar height
    // This is O(1) instead of O(n)
    const avgPageHeight = (ESTIMATED_PAGE_HEIGHT * scale) + PAGE_GAP;
    const estimatedPage = Math.max(1, Math.min(totalPages, 
      Math.floor((scrollTop - 16 + 100) / avgPageHeight) + 1
    ));
    
    onPageChange(estimatedPage);
  }, [totalPages, onPageChange, scale]);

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

  if (totalPages === 0) {
    return (
      <div className="flex-1 flex items-center justify-center bg-muted/20">
        <div className="text-center text-muted-foreground">
          <p className="text-lg font-medium">No PDF loaded</p>
          <p className="text-sm mt-1">Click the open button to select a file</p>
        </div>
      </div>
    );
  }

  // Calculate page offset on-demand (O(1) since all pages have same estimated size initially)
  // For pages we've rendered, we use actual dimensions; otherwise use estimates
  const getPageOffset = useCallback((pageNum: number): number => {
    let offset = 16; // p-4 padding = 16px
    // For simplicity, use estimated height for all pages
    // This is O(1) instead of O(n) precomputation
    const avgHeight = (ESTIMATED_PAGE_HEIGHT * scale) + PAGE_GAP;
    offset += (pageNum - 1) * avgHeight;
    return offset;
  }, [scale]);

  // Calculate total content height
  const totalContentHeight = useMemo(() => {
    const avgHeight = (ESTIMATED_PAGE_HEIGHT * scale) + PAGE_GAP;
    return 32 + (totalPages * avgHeight) - PAGE_GAP; // padding + pages - last gap
  }, [totalPages, scale]);

  // Convert pagesInDOM Set to sorted array for rendering
  const pagesToRenderInDOM = useMemo(() => {
    return Array.from(pagesInDOM).sort((a, b) => a - b);
  }, [pagesInDOM]);

  return (
    <div
      ref={containerRef}
      className="flex-1 overflow-auto bg-muted/20"
    >
      {/* Virtual container with full height */}
      <div 
        className="relative"
        style={{ 
          height: totalContentHeight,
          minHeight: totalContentHeight,
        }}
      >
        {/* Only render pages that are in the DOM window */}
        {pagesToRenderInDOM.map((pageNum) => {
          const dims = pageDimensions.current.get(pageNum);
          const pageWidth = dims ? dims.width * scale : ESTIMATED_PAGE_WIDTH * scale;
          const pageHeight = dims ? dims.height * scale : ESTIMATED_PAGE_HEIGHT * scale;
          const topOffset = getPageOffset(pageNum);

          return (
            <div
              key={pageNum}
              ref={(el) => setPageRef(pageNum, 'container', el)}
              className="absolute left-1/2 -translate-x-1/2"
              style={{
                top: topOffset,
                width: pageWidth,
                height: pageHeight,
              }}
            >
              <div className={cn(
                "relative shadow-lg bg-white dark:bg-zinc-100 transition-shadow w-full h-full",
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
