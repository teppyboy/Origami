import { PDFDocumentProxy } from 'pdfjs-dist';

export const loadPDF = async (url: string): Promise<PDFDocumentProxy> => {
    const pdfjsLib = await import('pdfjs-dist/build/pdf');
    pdfjsLib.GlobalWorkerOptions.workerSrc = `//cdnjs.cloudflare.com/ajax/libs/pdf.js/${pdfjsLib.version}/pdf.worker.js`;
    
    const pdf = await pdfjsLib.getDocument(url).promise;
    return pdf;
};

export const getPageText = async (pdf: PDFDocumentProxy, pageNumber: number): Promise<string> => {
    const page = await pdf.getPage(pageNumber);
    const textContent = await page.getTextContent();
    const textItems = textContent.items.map(item => item.str);
    return textItems.join(' ');
};