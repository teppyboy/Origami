import { useEffect, useRef, useCallback, useState, useMemo } from 'react';
import type * as pdfjsLib from 'pdfjs-dist';
import { renderPage } from '../utils/pdfHelpers';
import { cn } from '@/lib/utils';

// Number of pages to preload around current page
const PRELOAD_RANGE = 5;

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

  // Set up Intersection Observer to track visible thumbnails
  useEffect(() => {
    if (!containerRef.current || !isOpen) return;

    const observer = new IntersectionObserver(
      (entries) => {
        setVisiblePages(prev => {
          const newVisible = new Set(prev);
          entries.forEach(entry => {
            const pageNum = parseInt(entry.target.getAttribute('data-page') || '0', 10);
            if (pageNum > 0) {
              if (entry.isIntersecting) {
                newVisible.add(pageNum);
              } else {
                newVisible.delete(pageNum);
              }
            }
          });
          return newVisible;
        });
      },
      {
        root: containerRef.current,
        rootMargin: '100px 0px', // Preload slightly before visible
        threshold: 0
      }
    );

    // Observe all thumbnail buttons
    buttonRefs.current.forEach((button) => {
      observer.observe(button);
    });

    return () => observer.disconnect();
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

  // Scroll to current page thumbnail
  useEffect(() => {
    if (!containerRef.current) return;

    const thumbnail = containerRef.current.querySelector(`[data-page="${currentPage}"]`);
    if (thumbnail) {
      thumbnail.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [currentPage]);

  if (totalPages === 0 || !isOpen) return null;

  return (
    <div className="w-48 border-r border-border bg-card flex flex-col overflow-hidden">
      <div className="px-3 py-2 border-b border-border">
        <h3 className="text-sm font-medium text-muted-foreground">Pages</h3>
      </div>
      <div ref={containerRef} className="flex-1 overflow-y-auto p-2 space-y-2">
        {Array.from({ length: totalPages }, (_, i) => i + 1).map((pageNum) => (
          <button
            key={pageNum}
            ref={(el) => {
              if (el) buttonRefs.current.set(pageNum, el);
            }}
            data-page={pageNum}
            onClick={() => onPageSelect(pageNum)}
            className={cn(
              "w-full p-1.5 rounded-md transition-colors flex flex-col items-center gap-1",
              "hover:bg-accent",
              currentPage === pageNum && "bg-accent ring-2 ring-primary"
            )}
          >
            <div className="bg-white shadow-sm rounded overflow-hidden">
              <canvas
                ref={(el) => {
                  if (el) thumbnailRefs.current.set(pageNum, el);
                }}
                className="block max-w-full"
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
  );
}
