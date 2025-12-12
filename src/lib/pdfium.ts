/**
 * PDFium WebAssembly library initialization and management
 * This module provides a singleton for the PDFium library instance
 */

import { init, type WrappedPdfiumModule, DEFAULT_PDFIUM_WASM_URL } from '@embedpdf/pdfium';

// Type alias for convenience
export type PdfiumInstance = WrappedPdfiumModule;

// Singleton PDFium instance
let pdfiumInstance: PdfiumInstance | null = null;
let initPromise: Promise<PdfiumInstance> | null = null;

/**
 * Initialize PDFium library (singleton pattern)
 * Returns the same instance if already initialized
 */
export async function initializePdfium(): Promise<PdfiumInstance> {
  // Return existing instance if available
  if (pdfiumInstance) {
    return pdfiumInstance;
  }

  // Return existing initialization promise if in progress
  if (initPromise) {
    return initPromise;
  }

  // Start initialization
  initPromise = (async () => {
    console.log('[PDFium] Initializing PDFium WebAssembly...');
    const startTime = performance.now();

    try {
      // Fetch the WASM binary from the default URL provided by the package
      const wasmResponse = await fetch(DEFAULT_PDFIUM_WASM_URL);
      const wasmBinary = await wasmResponse.arrayBuffer();
      
      console.log(`[PDFium] WASM binary loaded: ${(wasmBinary.byteLength / 1024 / 1024).toFixed(2)} MB`);

      // Initialize PDFium with the WASM binary
      const pdfium = await init({ wasmBinary });

      // IMPORTANT: Call PDFiumExt_Init() to initialize the library extensions
      pdfium.PDFiumExt_Init();

      const elapsed = ((performance.now() - startTime) / 1000).toFixed(2);
      console.log(`[PDFium] Initialized successfully in ${elapsed}s`);

      pdfiumInstance = pdfium;
      return pdfium;
    } catch (error) {
      console.error('[PDFium] Failed to initialize:', error);
      initPromise = null; // Reset so we can try again
      throw error;
    }
  })();

  return initPromise;
}

/**
 * Get the initialized PDFium instance
 * Throws if not initialized yet
 */
export function getPdfium(): PdfiumInstance {
  if (!pdfiumInstance) {
    throw new Error('PDFium not initialized. Call initializePdfium() first.');
  }
  return pdfiumInstance;
}

/**
 * Check if PDFium is initialized
 */
export function isPdfiumInitialized(): boolean {
  return pdfiumInstance !== null;
}

/**
 * PDFDocument wrapper class for easier resource management
 * Handles memory cleanup automatically
 */
export class PDFiumDocument {
  private pdfium: PdfiumInstance;
  private docPtr: number;
  private filePtr: number;
  private _pageCount: number;
  private _isClosed: boolean = false;

  private constructor(
    pdfium: PdfiumInstance, 
    docPtr: number, 
    filePtr: number, 
    pageCount: number
  ) {
    this.pdfium = pdfium;
    this.docPtr = docPtr;
    this.filePtr = filePtr;
    this._pageCount = pageCount;
  }

  /**
   * Load a PDF document from a Uint8Array
   */
  static async load(pdfData: Uint8Array): Promise<PDFiumDocument> {
    const pdfium = await initializePdfium();

    // Allocate memory in WASM heap for the PDF data
    const filePtr = pdfium.pdfium.wasmExports.malloc(pdfData.length);
    if (!filePtr) {
      throw new Error('Failed to allocate memory for PDF data');
    }

    // Copy PDF data to WASM heap
    // HEAPU8 is available on the EmscriptenModule but not in the types
    (pdfium.pdfium as unknown as { HEAPU8: Uint8Array }).HEAPU8.set(pdfData, filePtr);

    // Load the document - password is a string, use empty string for no password
    const docPtr = pdfium.FPDF_LoadMemDocument(filePtr, pdfData.length, '');
    
    if (!docPtr) {
      const error = pdfium.FPDF_GetLastError();
      pdfium.pdfium.wasmExports.free(filePtr);
      
      // Handle error codes
      const errorMessages: Record<number, string> = {
        1: 'Unknown error',
        2: 'File not found or could not be opened',
        3: 'File format error',
        4: 'Password required',
        5: 'Unsupported security scheme',
        6: 'Page not found',
      };
      
      throw new Error(`Failed to load PDF: ${errorMessages[error] || `Error code ${error}`}`);
    }

    const pageCount = pdfium.FPDF_GetPageCount(docPtr);
    console.log(`[PDFium] Document loaded: ${pageCount} pages`);

    return new PDFiumDocument(pdfium, docPtr, filePtr, pageCount);
  }

  /**
   * Get the number of pages in the document
   * Named to match PDF.js PDFDocumentProxy interface
   */
  get numPages(): number {
    return this._pageCount;
  }

  /**
   * Get the number of pages (alias for numPages)
   */
  get pageCount(): number {
    return this._pageCount;
  }

  /**
   * Get the document pointer for direct API access
   */
  get documentPointer(): number {
    if (this._isClosed) {
      throw new Error('Document has been closed');
    }
    return this.docPtr;
  }

  /**
   * Get the PDFium instance for direct API access
   */
  get instance(): PdfiumInstance {
    return this.pdfium;
  }

  /**
   * Check if document is closed
   */
  get isClosed(): boolean {
    return this._isClosed;
  }

  /**
   * Get page dimensions (0-indexed pageIndex)
   */
  getPageDimensions(pageIndex: number): { width: number; height: number } {
    if (this._isClosed) {
      throw new Error('Document has been closed');
    }
    if (pageIndex < 0 || pageIndex >= this._pageCount) {
      throw new Error(`Invalid page index: ${pageIndex}. Document has ${this._pageCount} pages.`);
    }

    const pagePtr = this.pdfium.FPDF_LoadPage(this.docPtr, pageIndex);
    if (!pagePtr) {
      throw new Error(`Failed to load page ${pageIndex}`);
    }

    try {
      const width = this.pdfium.FPDF_GetPageWidthF(pagePtr);
      const height = this.pdfium.FPDF_GetPageHeightF(pagePtr);
      return { width, height };
    } finally {
      this.pdfium.FPDF_ClosePage(pagePtr);
    }
  }

  /**
   * Render a page to a canvas (0-indexed pageIndex)
   */
  renderPageToCanvas(
    pageIndex: number, 
    canvas: HTMLCanvasElement, 
    scale: number = 1.5
  ): void {
    if (this._isClosed) {
      throw new Error('Document has been closed');
    }
    if (pageIndex < 0 || pageIndex >= this._pageCount) {
      throw new Error(`Invalid page index: ${pageIndex}. Document has ${this._pageCount} pages.`);
    }

    const pagePtr = this.pdfium.FPDF_LoadPage(this.docPtr, pageIndex);
    if (!pagePtr) {
      throw new Error(`Failed to load page ${pageIndex}`);
    }

    try {
      // Get page dimensions
      const width = this.pdfium.FPDF_GetPageWidthF(pagePtr);
      const height = this.pdfium.FPDF_GetPageHeightF(pagePtr);

      // Calculate scaled dimensions
      const scaledWidth = Math.ceil(width * scale);
      const scaledHeight = Math.ceil(height * scale);

      // Set canvas size
      canvas.width = scaledWidth;
      canvas.height = scaledHeight;

      // Create bitmap for rendering
      const bitmapPtr = this.pdfium.FPDFBitmap_Create(scaledWidth, scaledHeight, 0);
      if (!bitmapPtr) {
        throw new Error('Failed to create bitmap');
      }

      try {
        // Fill with white background (BGRA format: 0xFFFFFFFF = white)
        this.pdfium.FPDFBitmap_FillRect(bitmapPtr, 0, 0, scaledWidth, scaledHeight, 0xFFFFFFFF);

        // Render the page to the bitmap
        // Flags: 16 = FPDF_LCD_TEXT (optimized for LCD displays)
        this.pdfium.FPDF_RenderPageBitmap(
          bitmapPtr,
          pagePtr,
          0, 0,           // Start position
          scaledWidth, scaledHeight, // Size
          0,              // Rotation (0 = no rotation)
          16              // Flags: FPDF_LCD_TEXT
        );

        // Get bitmap buffer and stride
        const bufferPtr = this.pdfium.FPDFBitmap_GetBuffer(bitmapPtr);
        const stride = this.pdfium.FPDFBitmap_GetStride(bitmapPtr);

        // Copy the BGRA data to an ImageData
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          throw new Error('Could not get canvas 2d context');
        }

        const imageData = ctx.createImageData(scaledWidth, scaledHeight);
        // HEAPU8 is available on the EmscriptenModule but not in the types
        const sourceBuffer = (this.pdfium.pdfium as unknown as { HEAPU8: Uint8Array }).HEAPU8;

        // Convert BGRA to RGBA
        for (let y = 0; y < scaledHeight; y++) {
          for (let x = 0; x < scaledWidth; x++) {
            const sourceOffset = bufferPtr + (y * stride) + (x * 4);
            const destOffset = (y * scaledWidth + x) * 4;

            // PDFium uses BGRA, canvas ImageData uses RGBA
            imageData.data[destOffset + 0] = sourceBuffer[sourceOffset + 2]; // R <- B
            imageData.data[destOffset + 1] = sourceBuffer[sourceOffset + 1]; // G <- G
            imageData.data[destOffset + 2] = sourceBuffer[sourceOffset + 0]; // B <- R
            imageData.data[destOffset + 3] = sourceBuffer[sourceOffset + 3]; // A <- A
          }
        }

        // Draw to canvas
        ctx.putImageData(imageData, 0, 0);

      } finally {
        // Clean up bitmap
        this.pdfium.FPDFBitmap_Destroy(bitmapPtr);
      }
    } finally {
      // Clean up page
      this.pdfium.FPDF_ClosePage(pagePtr);
    }
  }

  /**
   * Extract text from a page (0-indexed pageIndex)
   */
  extractPageText(pageIndex: number): string {
    if (this._isClosed) {
      throw new Error('Document has been closed');
    }
    if (pageIndex < 0 || pageIndex >= this._pageCount) {
      throw new Error(`Invalid page index: ${pageIndex}. Document has ${this._pageCount} pages.`);
    }

    const pagePtr = this.pdfium.FPDF_LoadPage(this.docPtr, pageIndex);
    if (!pagePtr) {
      throw new Error(`Failed to load page ${pageIndex}`);
    }

    try {
      const textPagePtr = this.pdfium.FPDFText_LoadPage(pagePtr);
      if (!textPagePtr) {
        return ''; // No text on this page
      }

      try {
        const charCount = this.pdfium.FPDFText_CountChars(textPagePtr);
        if (charCount <= 0) {
          return '';
        }

        // Allocate buffer for UTF-16 text (+1 for null terminator)
        const bufferSize = (charCount + 1) * 2; // UTF-16 = 2 bytes per char
        const textBufferPtr = this.pdfium.pdfium.wasmExports.malloc(bufferSize);

        try {
          const extractedLength = this.pdfium.FPDFText_GetText(
            textPagePtr,
            0,           // Start index
            charCount,   // Count
            textBufferPtr // Output buffer
          );

          if (extractedLength > 0) {
            return this.pdfium.pdfium.UTF16ToString(textBufferPtr);
          }
          return '';
        } finally {
          this.pdfium.pdfium.wasmExports.free(textBufferPtr);
        }
      } finally {
        this.pdfium.FPDFText_ClosePage(textPagePtr);
      }
    } finally {
      this.pdfium.FPDF_ClosePage(pagePtr);
    }
  }

  /**
   * Close the document and free all resources
   */
  close(): void {
    if (this._isClosed) {
      return;
    }

    console.log('[PDFium] Closing document...');
    this.pdfium.FPDF_CloseDocument(this.docPtr);
    this.pdfium.pdfium.wasmExports.free(this.filePtr);
    this._isClosed = true;
  }

  /**
   * Alias for close() to match PDF.js destroy() pattern
   */
  destroy(): void {
    this.close();
  }
}
