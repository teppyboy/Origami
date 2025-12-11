// This file defines TypeScript types and interfaces related to PDF documents.

export interface PDFPage {
  pageNumber: number;
  textContent: string;
  viewport: {
    width: number;
    height: number;
  };
}

export interface PDFDocument {
  numPages: number;
  title?: string;
  author?: string;
  subject?: string;
  keywords?: string;
  pages: PDFPage[];
}

export interface PDFMetadata {
  title?: string;
  author?: string;
  subject?: string;
  keywords?: string;
  creationDate?: string;
  modificationDate?: string;
}