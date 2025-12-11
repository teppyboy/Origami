import React from 'react';
import PDFViewer from './components/PDFViewer';
import PageNavigation from './components/PageNavigation';
import Toolbar from './components/Toolbar';
import TextSelection from './components/TextSelection';
import { usePDFDocument } from './hooks/usePDFDocument';
import { usePageNavigation } from './hooks/usePageNavigation';
import { useTextSelection } from './hooks/useTextSelection';

const App: React.FC = () => {
  const { pdfDocument, loading } = usePDFDocument();
  const { currentPage, nextPage, previousPage } = usePageNavigation();
  const { selectedText, handleTextSelection } = useTextSelection();

  if (loading) {
    return <div>Loading PDF...</div>;
  }

  return (
    <div className="app">
      <Toolbar />
      <PDFViewer pdfDocument={pdfDocument} currentPage={currentPage} onTextSelection={handleTextSelection} />
      <TextSelection selectedText={selectedText} />
      <PageNavigation currentPage={currentPage} nextPage={nextPage} previousPage={previousPage} />
    </div>
  );
};

export default App;