import { useState, useCallback } from 'react';
import { loadPDFDocument, fileToArrayBuffer } from '../utils/pdfHelpers';
import type { PDFDocumentState } from '../types/pdf';

export function usePDFDocument() {
  const [state, setState] = useState<PDFDocumentState>({
    document: null,
    numPages: 0,
    isLoading: false,
    error: null,
  });

  const loadDocument = useCallback(async (source: File | string) => {
    setState((prev) => ({ ...prev, isLoading: true, error: null }));
    
    try {
      let pdfData: ArrayBuffer;
      
      if (source instanceof File) {
        pdfData = await fileToArrayBuffer(source);
      } else {
        // Fetch URL and get as ArrayBuffer
        const response = await fetch(source);
        pdfData = await response.arrayBuffer();
      }
      
      const document = await loadPDFDocument(pdfData);
      
      setState({
        document,
        numPages: document.numPages,
        isLoading: false,
        error: null,
      });
      
      return document;
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Failed to load PDF';
      setState((prev) => ({
        ...prev,
        isLoading: false,
        error: errorMessage,
      }));
      throw error;
    }
  }, []);

  const closeDocument = useCallback(() => {
    if (state.document) {
      state.document.destroy();
    }
    setState({
      document: null,
      numPages: 0,
      isLoading: false,
      error: null,
    });
  }, [state.document]);

  return {
    ...state,
    loadDocument,
    closeDocument,
  };
}
