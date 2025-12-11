import { useEffect, useState } from 'react';
import { PDFDocumentProxy } from 'pdfjs-dist';

const usePDFDocument = (url: string) => {
  const [pdfDocument, setPdfDocument] = useState<PDFDocumentProxy | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const loadPDF = async () => {
      try {
        const pdf = await window.pdfjsLib.getDocument(url).promise;
        setPdfDocument(pdf);
      } catch (err) {
        setError('Failed to load PDF document');
      } finally {
        setLoading(false);
      }
    };

    loadPDF();
  }, [url]);

  return { pdfDocument, loading, error };
};

export default usePDFDocument;