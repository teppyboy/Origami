import { useState, useEffect, useCallback } from "react";
import "./App.css";
import { PDFViewer } from "./components/PDFViewer";
import { Toolbar } from "./components/Toolbar";
import { Sidebar } from "./components/Sidebar";
import { SearchBox, SearchBoxHandle } from "./components/SearchBox";
import { useMuPDFImages } from "./hooks/useMuPDFImages";
import { usePageNavigation } from "./hooks/usePageNavigation";
import { useRef } from "react";

function App() {
  const [file, setFile] = useState<File | null>(null);
  const [filePath, setFilePath] = useState<string | undefined>(undefined);
  const [isSidebarOpen, setIsSidebarOpen] = useState(true);
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [currentSearchPage, setCurrentSearchPage] = useState<number | null>(
    null,
  );
  const [searchResultPages, setSearchResultPages] = useState<number[]>([]);
  const [scrollBehavior, setScrollBehavior] = useState<"smooth" | "instant">(
    "smooth",
  );
  const searchBoxRef = useRef<SearchBoxHandle>(null);
  const [isDarkMode, setIsDarkMode] = useState(() => {
    // Check for saved preference or system preference
    if (typeof window !== "undefined") {
      const saved = localStorage.getItem("theme");
      if (saved) return saved === "dark";
      return window.matchMedia("(prefers-color-scheme: dark)").matches;
    }
    return false;
  });

  const {
    isLoading,
    error,
    pdfInfo,
    totalPages,
    imageLoadVersion,
    initializePDF,
    getPageImage,
    updateCurrentPage,
    setSearchResultPages: setSearchPagesToPreload,
  } = useMuPDFImages();

  const { currentPage, scale, goToPage, setScale } =
    usePageNavigation(totalPages);

  // Apply dark mode class to document
  useEffect(() => {
    if (isDarkMode) {
      window.document.documentElement.classList.add("dark");
    } else {
      window.document.documentElement.classList.remove("dark");
    }
    localStorage.setItem("theme", isDarkMode ? "dark" : "light");
  }, [isDarkMode]);

  // Load PDF when file changes
  useEffect(() => {
    if (file) {
      initializePDF(file, filePath);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file]);

  // Update current page for preloading
  useEffect(() => {
    if (pdfInfo && currentPage > 0) {
      updateCurrentPage(currentPage, scale);
      // Also preload thumbnails for sidebar at thumbnail scale (0.2)
      updateCurrentPage(currentPage, 0.2);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentPage, scale, pdfInfo?.total_pages]);

  // Update search result pages in the hook when they change
  useEffect(() => {
    setSearchPagesToPreload(searchResultPages);
  }, [searchResultPages, setSearchPagesToPreload]);

  // Handle keyboard navigation
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Open file dialog with Ctrl+O
      if ((e.ctrlKey || e.metaKey) && e.key === "o") {
        e.preventDefault();
        const input = window.document.querySelector(
          'input[type="file"]',
        ) as HTMLInputElement;
        input?.click();
        return;
      }

      // Open search with Ctrl+F
      if ((e.ctrlKey || e.metaKey) && e.key === "f") {
        e.preventDefault();
        if (!isSearchOpen) {
          setIsSearchOpen(true);
        }
        // Always focus the search box (whether opening or already open)
        // Use setTimeout to ensure the component has rendered if it was just opened
        setTimeout(() => {
          searchBoxRef.current?.focus();
        }, 0);
        return;
      }

      // Close search with Escape when search is open
      if (e.key === "Escape" && isSearchOpen) {
        setIsSearchOpen(false);
        setCurrentSearchPage(null);
        return;
      }

      // Don't handle navigation keys when search is open
      if (isSearchOpen) return;

      if (!pdfInfo) return;

      switch (e.key) {
        case "ArrowLeft":
        case "ArrowUp":
        case "PageUp":
          e.preventDefault();
          goToPage(currentPage - 1);
          break;
        case "ArrowRight":
        case "ArrowDown":
        case "PageDown":
        case " ":
          e.preventDefault();
          goToPage(currentPage + 1);
          break;
        case "Home":
          e.preventDefault();
          goToPage(1);
          break;
        case "End":
          e.preventDefault();
          goToPage(totalPages);
          break;
        case "+":
        case "=":
          if (e.ctrlKey || e.metaKey) {
            e.preventDefault();
            setScale(scale + 0.25);
          }
          break;
        case "-":
          if (e.ctrlKey || e.metaKey) {
            e.preventDefault();
            setScale(scale - 0.25);
          }
          break;
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [
    pdfInfo,
    currentPage,
    totalPages,
    scale,
    goToPage,
    setScale,
    isSearchOpen,
  ]);

  const handleToggleSidebar = () => setIsSidebarOpen(!isSidebarOpen);
  const handleToggleDarkMode = () => setIsDarkMode(!isDarkMode);
  const handleToggleSearch = () => {
    setIsSearchOpen(!isSearchOpen);
    if (isSearchOpen) {
      setCurrentSearchPage(null);
    }
  };

  // Handle navigation to search match - use instant scroll for programmatic navigation
  const handleNavigateToPage = useCallback(
    (page: number, searchPages?: number[]) => {
      console.log("[App] handleNavigateToPage called");
      console.log("[App] Target page:", page);
      console.log("[App] Current page before navigation:", currentPage);
      if (searchPages) {
        console.log("[App] Setting search result pages:", searchPages);
        setSearchResultPages(searchPages);
      }
      setScrollBehavior("instant");
      setCurrentSearchPage(page);
      goToPage(page);
      console.log("[App] goToPage called with page:", page);
      // Reset to smooth after navigation
      setTimeout(() => setScrollBehavior("smooth"), 100);
    },
    [goToPage, currentPage],
  );

  // Handle page change from toolbar (page input, arrows, etc.) - instant scroll
  const handleToolbarPageChange = useCallback(
    (page: number) => {
      setScrollBehavior("instant");
      goToPage(page);
      setTimeout(() => setScrollBehavior("smooth"), 100);
    },
    [goToPage],
  );

  // Handle page select from sidebar - instant scroll
  const handleSidebarPageSelect = useCallback(
    (page: number) => {
      setScrollBehavior("instant");
      goToPage(page);
      setTimeout(() => setScrollBehavior("smooth"), 100);
    },
    [goToPage],
  );

  // Clear search highlights when search closes
  const handleCloseSearch = useCallback(() => {
    setIsSearchOpen(false);
    setCurrentSearchPage(null);
    setSearchResultPages([]);
  }, []);

  // Handle file selection with optional path for large files
  const handleFileSelect = useCallback((selectedFile: File, path?: string) => {
    setFile(selectedFile);
    setFilePath(path);
  }, []);

  return (
    <div className="h-screen flex flex-col bg-background relative">
      {/* Toolbar */}
      <Toolbar
        onFileSelect={handleFileSelect}
        currentPage={currentPage}
        numPages={totalPages}
        scale={scale}
        onPageChange={handleToolbarPageChange}
        onScaleChange={setScale}
        isSidebarOpen={isSidebarOpen}
        onToggleSidebar={handleToggleSidebar}
        isDarkMode={isDarkMode}
        onToggleDarkMode={handleToggleDarkMode}
        isSearchOpen={isSearchOpen}
        onToggleSearch={handleToggleSearch}
      />

      {/* Search Box */}
      <SearchBox
        ref={searchBoxRef}
        isOpen={isSearchOpen}
        onClose={handleCloseSearch}
        onNavigateToPage={handleNavigateToPage}
        pdfLoaded={!!pdfInfo}
      />

      {/* Main Content Area */}
      <div className="flex-1 flex overflow-hidden">
        {/* Sidebar with thumbnails */}
        <Sidebar
          getPageImage={getPageImage}
          totalPages={totalPages}
          currentPage={currentPage}
          onPageSelect={handleSidebarPageSelect}
          isOpen={isSidebarOpen}
          scale={0.2}
          imageLoadVersion={imageLoadVersion}
        />

        {/* Loading State */}
        {isLoading && (
          <div className="flex-1 flex items-center justify-center">
            <div className="text-center">
              <div className="animate-spin rounded-full h-10 w-10 border-b-2 border-primary mx-auto"></div>
              <p className="mt-4 text-muted-foreground">Loading PDF...</p>
            </div>
          </div>
        )}

        {/* Error State */}
        {error && (
          <div className="flex-1 flex items-center justify-center">
            <div className="text-center text-destructive">
              <p className="text-lg font-medium">Error loading PDF</p>
              <p className="text-sm mt-1">{error}</p>
            </div>
          </div>
        )}

        {/* PDF Viewer */}
        {!isLoading && !error && (
          <PDFViewer
            getPageImage={getPageImage}
            totalPages={totalPages}
            currentPage={currentPage}
            scale={scale}
            onPageChange={goToPage}
            scrollBehavior={scrollBehavior}
            currentSearchPage={currentSearchPage}
            imageLoadVersion={imageLoadVersion}
          />
        )}
      </div>

      {/* Status Bar */}
      {pdfInfo && totalPages > 0 && (
        <div className="bg-muted/50 border-t border-border px-3 py-1 flex items-center justify-between text-xs text-muted-foreground">
          <span>
            Page {currentPage} of {totalPages}
          </span>
          <span>Zoom: {Math.round(scale * 100)}%</span>
        </div>
      )}
    </div>
  );
}

export default App;
