import type * as pdfjsLib from 'pdfjs-dist';

export interface PDFDocumentState {
  document: pdfjsLib.PDFDocumentProxy | null;
  numPages: number;
  isLoading: boolean;
  error: string | null;
}

export interface PageNavigationState {
  currentPage: number;
  scale: number;
}

export interface TextSelectionState {
  selectedText: string;
  isSelecting: boolean;
}

export interface PDFViewerProps {
  file: File | string | null;
}

export interface PageNavigationProps {
  currentPage: number;
  numPages: number;
  scale: number;
  onPageChange: (page: number) => void;
  onScaleChange: (scale: number) => void;
}

export interface ToolbarProps {
  onFileSelect: (file: File) => void;
  currentPage: number;
  numPages: number;
  scale: number;
  onPageChange: (page: number) => void;
  onScaleChange: (scale: number) => void;
}
