import { useEffect, useRef, useCallback, useState, useMemo } from 'react';
import type * as pdfjsLib from 'pdfjs-dist';
import { renderPage } from '../utils/pdfHelpers';
import { cn } from '@/lib/utils';

// Number of pages to preload around current page
const PRELOAD_RANGE = 10;
// Estimated thumbnail height including padding
const THUMBNAIL_HEIGHT = 120; // Approximate height per thumbnail item
// Virtualization buffer
const VIRTUAL_BUFFER = 5;

interface SidebarProps {
  totalPages: number;
  getPageDocument: (pageNum: number) => pdfjsLib.PDFDocumentProxy | null;
  getLocalPageNumber: (pageNum: number) => number;
  currentPage: number;
  onPageSelect: (page: number) => void;
  isOpen: boolean;
}

export function Sidebar({ totalPages, getPageDocument, getLocalPageNumber, currentPage, onPageSelect, isOpen }: SidebarProps) {
  const thumbnailRefs = useRef<Map<number, HTMLCanvasElement>>(new Map());
  const buttonRefs = useRef<Map<number, HTMLButtonElement>>(new Map());
  const containerRef = useRef<HTMLDivElement>(null);
  const renderedPages = useRef<Set<number>>(new Set());
  const [visiblePages, setVisiblePages] = useState<Set<number>>(new Set());

  const thumbnailScale = 0.2; // Small thumbnails

  // Calculate pages to render: visible pages + pages near current page
  const pagesToRender = useMemo(() => {
    const pages = new Set<number>();

    // Add visible pages
    visiblePages.forEach(page => pages.add(page));

    // Add pages near current page
    const start = Math.max(1, currentPage - PRELOAD_RANGE);
    const end = Math.min(totalPages, currentPage + PRELOAD_RANGE);
    for (let i = start; i <= end; i++) {
      pages.add(i);
    }

    return pages;
  }, [visiblePages, currentPage, totalPages]);

  // Render thumbnail for a specific page
  const renderThumbnail = useCallback(async (pageNum: number) => {
    const document = getPageDocument(pageNum);
    if (!document) return;
    if (renderedPages.current.has(pageNum)) return;

    const canvas = thumbnailRefs.current.get(pageNum);
    if (!canvas) return;

    try {
      const localPageNum = getLocalPageNumber(pageNum);
      await renderPage(document, localPageNum, canvas, thumbnailScale);
      renderedPages.current.add(pageNum);
    } catch (error) {
      console.error(`Error rendering thumbnail ${pageNum}:`, error);
    }
  }, [getPageDocument, getLocalPageNumber, thumbnailScale]);

  // Reset rendered pages when totalPages changes (new PDF loaded)
  useEffect(() => {
    renderedPages.current.clear();
  }, [totalPages]);

  // Track visible pages based on scroll position (faster than IntersectionObserver for virtualization)
  useEffect(() => {
    if (!containerRef.current || !isOpen) return;

    const handleScroll = () => {
      const container = containerRef.current;
      if (!container) return;
      
      const scrollTop = container.scrollTop;
      const viewportHeight = container.clientHeight;
      
      // Calculate which pages are visible based on scroll position
      const firstVisible = Math.max(1, Math.floor(scrollTop / THUMBNAIL_HEIGHT) + 1);
      const lastVisible = Math.min(totalPages, Math.ceil((scrollTop + viewportHeight) / THUMBNAIL_HEIGHT) + 1);
      
      const newVisible = new Set<number>();
      for (let i = firstVisible; i <= lastVisible; i++) {
        newVisible.add(i);
      }
      
      setVisiblePages(newVisible);
    };

    // Initial calculation
    handleScroll();
    
    containerRef.current.addEventListener('scroll', handleScroll);
    return () => containerRef.current?.removeEventListener('scroll', handleScroll);
  }, [isOpen, totalPages]);

  // Render thumbnails that should be rendered
  useEffect(() => {
    if (totalPages === 0 || !isOpen) return;

    // Small delay to ensure canvas refs are set
    const timeoutId = setTimeout(() => {
      pagesToRender.forEach(pageNum => {
        renderThumbnail(pageNum);
      });
    }, 50);

    return () => clearTimeout(timeoutId);
  }, [totalPages, isOpen, pagesToRender, renderThumbnail]);

  // Scroll to current page thumbnail using scroll position
  useEffect(() => {
    if (!containerRef.current || !isOpen) return;

    const targetScrollTop = (currentPage - 1) * THUMBNAIL_HEIGHT - containerRef.current.clientHeight / 2 + THUMBNAIL_HEIGHT / 2;
    containerRef.current.scrollTo({
      top: Math.max(0, targetScrollTop),
      behavior: 'smooth'
    });
  }, [currentPage, isOpen]);

  // Calculate which pages should be in DOM for virtualization
  // This must be before any early returns to follow Rules of Hooks
  const sidebarPagesInDOM = useMemo(() => {
    if (totalPages === 0) return [];
    const pages = new Set<number>();
    // Pages around current page
    const start = Math.max(1, currentPage - PRELOAD_RANGE - VIRTUAL_BUFFER);
    const end = Math.min(totalPages, currentPage + PRELOAD_RANGE + VIRTUAL_BUFFER);
    for (let i = start; i <= end; i++) {
      pages.add(i);
    }
    // Also add visible pages
    visiblePages.forEach(page => pages.add(page));
    return Array.from(pages).sort((a, b) => a - b);
  }, [currentPage, totalPages, visiblePages]);

  // Total height for virtual scrolling
  const totalSidebarHeight = totalPages * THUMBNAIL_HEIGHT;

  if (totalPages === 0 || !isOpen) return null;

  return (
    <div className="w-24 border-r border-border bg-card flex flex-col overflow-hidden">
      <div className="px-3 py-2 border-b border-border">
        <h3 className="text-sm font-medium text-muted-foreground">Pages</h3>
      </div>
      <div ref={containerRef} className="flex-1 overflow-y-auto p-2">
        {/* Virtual container */}
        <div className="relative" style={{ height: totalSidebarHeight }}>
          {sidebarPagesInDOM.map((pageNum) => (
            <button
              key={pageNum}
              ref={(el) => {
                if (el) buttonRefs.current.set(pageNum, el);
              }}
              data-page={pageNum}
              onClick={() => onPageSelect(pageNum)}
              className={cn(
                "absolute left-0 right-0 p-1.5 rounded-md transition-colors flex flex-col items-center gap-1",
                "hover:bg-accent",
                currentPage === pageNum && "bg-accent ring-2 ring-primary"
              )}
              style={{
                top: (pageNum - 1) * THUMBNAIL_HEIGHT,
                height: THUMBNAIL_HEIGHT - 8, // Account for spacing
              }}
            >
              <div className="bg-white shadow-sm rounded overflow-hidden flex-1 flex items-center justify-center">
                <canvas
                  ref={(el) => {
                    if (el) thumbnailRefs.current.set(pageNum, el);
                  }}
                  className="block max-w-full max-h-full"
                />
              </div>
              <span className={cn(
                "text-xs",
                currentPage === pageNum ? "text-primary font-medium" : "text-muted-foreground"
              )}>
                {pageNum}
              </span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
