/**
 * PDF rendering helpers using PDFium WebAssembly
 * Provides functions for page rendering and text extraction
 */

import { PDFiumDocument } from '@/lib/pdfium';

/**
 * Render a page from a PDFiumDocument to a canvas
 */
export function renderPage(
  pdfDocument: PDFiumDocument,
  pageNumber: number,
  canvas: HTMLCanvasElement,
  scale: number = 1.5
): { promise: Promise<void>; cancel: () => void } {
  let isCancelled = false;

  const promise = (async () => {
    if (isCancelled) return;
    const pageIndex = pageNumber - 1;
    if (isCancelled) return;
    try {
      pdfDocument.renderPageToCanvas(pageIndex, canvas, scale);
    } catch (error) {
      if (!isCancelled) {
        console.error(`Error rendering page ${pageNumber}:`, error);
        throw error;
      }
    }
  })();

  return {
    promise,
    cancel: () => {
      isCancelled = true;
    }
  };
}

/**
 * Get text content from a page
 */
export async function getPageTextContent(
  pdfDocument: PDFiumDocument,
  pageNumber: number
): Promise<string> {
  const pageIndex = pageNumber - 1;
  return pdfDocument.extractPageText(pageIndex);
}

/**
 * Render text layer for text selection
 */
export async function renderTextLayer(
  pdfDocument: PDFiumDocument,
  pageNumber: number,
  textLayerDiv: HTMLDivElement,
  scale: number = 1.5
): Promise<void> {
  const pageIndex = pageNumber - 1;
  const { width, height } = pdfDocument.getPageDimensions(pageIndex);
  const scaledWidth = Math.ceil(width * scale);
  const scaledHeight = Math.ceil(height * scale);
  
  textLayerDiv.innerHTML = '';
  textLayerDiv.style.width = `${scaledWidth}px`;
  textLayerDiv.style.height = `${scaledHeight}px`;
  
  const text = pdfDocument.extractPageText(pageIndex);
  
  if (!text || text.trim().length === 0) {
    return;
  }
  
  const textSpan = window.document.createElement('span');
  textSpan.style.position = 'absolute';
  textSpan.style.top = '0';
  textSpan.style.left = '0';
  textSpan.style.width = '100%';
  textSpan.style.height = '100%';
  textSpan.style.fontSize = `${12 * scale}px`;
  textSpan.style.lineHeight = '1.2';
  textSpan.style.whiteSpace = 'pre-wrap';
  textSpan.style.wordBreak = 'break-word';
  textSpan.style.overflow = 'hidden';
  textSpan.style.color = 'transparent';
  textSpan.style.userSelect = 'text';
  textSpan.style.pointerEvents = 'auto';
  textSpan.textContent = text;
  
  textLayerDiv.appendChild(textSpan);
}

/**
 * Convert a File to ArrayBuffer
 */
export function fileToArrayBuffer(file: File): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (reader.result instanceof ArrayBuffer) {
        resolve(reader.result);
      } else {
        reject(new Error('Failed to read file as ArrayBuffer'));
      }
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(file);
  });
}

/**
 * Load a PDF document from various sources
 */
export async function loadPDFDocument(source: Uint8Array | ArrayBuffer): Promise<PDFiumDocument> {
  const data = source instanceof ArrayBuffer ? new Uint8Array(source) : source;
  return PDFiumDocument.load(data);
}
