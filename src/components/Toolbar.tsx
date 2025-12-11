import { useRef } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  ZoomIn,
  ZoomOut,
  FileUp,
  Home,
  PanelLeftClose,
  PanelLeft,
  Moon,
  Sun,
  RotateCw,
  SkipForward,
  Search
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Separator } from '@/components/ui/separator';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip';

interface ToolbarProps {
  onFileSelect: (file: File, filePath?: string) => void;
  currentPage: number;
  numPages: number;
  scale: number;
  onPageChange: (page: number) => void;
  onScaleChange: (scale: number) => void;
  isSidebarOpen: boolean;
  onToggleSidebar: () => void;
  isDarkMode: boolean;
  onToggleDarkMode: () => void;
  isSearchOpen: boolean;
  onToggleSearch: () => void;
}

export function Toolbar({
  onFileSelect,
  currentPage,
  numPages,
  scale,
  onPageChange,
  onScaleChange,
  isSidebarOpen,
  onToggleSidebar,
  isDarkMode,
  onToggleDarkMode,
  isSearchOpen,
  onToggleSearch,
}: ToolbarProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file && file.type === 'application/pdf') {
      // HTML input doesn't give us the path, so we pass undefined
      onFileSelect(file, undefined);
    }
  };

  const handleOpenFile = async () => {
    // Use Tauri's native file dialog to get both file and path
    try {
      const { open } = await import('@tauri-apps/plugin-dialog');
      const selected = await open({
        multiple: false,
        filters: [{ name: 'PDF Files', extensions: ['pdf'] }],
      });
      
      if (selected && typeof selected === 'string') {
        // We have the file path, read file info
        const fileName = selected.split(/[/\\]/).pop() || 'document.pdf';
        
        // Create a minimal File object with the path
        // The actual file reading will be done in Rust for large files
        const response = await fetch(`file://${selected}`).catch(() => null);
        
        if (response) {
          const blob = await response.blob();
          const file = new File([blob], fileName, { type: 'application/pdf' });
          onFileSelect(file, selected);
        } else {
          // If fetch fails (common with local files), create a placeholder File
          // and let Rust read the file directly using the path
          const placeholderBlob = new Blob([], { type: 'application/pdf' });
          const file = new File([placeholderBlob], fileName, { type: 'application/pdf' });
          // Set size property manually for threshold checking
          Object.defineProperty(file, 'size', { value: Number.MAX_SAFE_INTEGER });
          onFileSelect(file, selected);
        }
      }
    } catch (err) {
      console.error('[Toolbar] Error opening file dialog:', err);
      // Fallback to HTML file input
      fileInputRef.current?.click();
    }
  };

  const handlePageInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const page = parseInt(e.target.value, 10);
    if (!isNaN(page) && page >= 1 && page <= numPages) {
      onPageChange(page);
    }
  };

  const handlePageInputBlur = (e: React.FocusEvent<HTMLInputElement>) => {
    const page = parseInt(e.target.value, 10);
    if (isNaN(page) || page < 1) {
      onPageChange(1);
    } else if (page > numPages) {
      onPageChange(numPages);
    }
  };

  return (
    <TooltipProvider delayDuration={300}>
      <div className="flex items-center bg-muted/50 border-b border-border px-2 py-1.5 gap-1 relative">
        {/* Sidebar Toggle */}
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              onClick={onToggleSidebar}
            >
              {isSidebarOpen ? <PanelLeftClose className="size-4" /> : <PanelLeft className="size-4" />}
            </Button>
          </TooltipTrigger>
          <TooltipContent>
            <p>{isSidebarOpen ? 'Hide sidebar' : 'Show sidebar'}</p>
          </TooltipContent>
        </Tooltip>

        <Separator orientation="vertical" className="h-6 mx-1" />

        {/* File Controls */}
        <input
          ref={fileInputRef}
          type="file"
          accept=".pdf,application/pdf"
          onChange={handleFileChange}
          className="hidden"
        />
        <Tooltip>
          <TooltipTrigger asChild>
            <Button variant="ghost" size="icon-sm" onClick={handleOpenFile}>
              <FileUp className="size-4" />
            </Button>
          </TooltipTrigger>
          <TooltipContent>
            <p>Open PDF (Ctrl+O)</p>
          </TooltipContent>
        </Tooltip>

        {numPages > 0 && (
          <>
            <Separator orientation="vertical" className="h-6 mx-1" />

            {/* Page Navigation - Centered */}
            <div className="absolute left-1/2 -translate-x-1/2 flex items-center gap-1">
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    onClick={() => onPageChange(1)}
                    disabled={currentPage === 1}
                  >
                    <Home className="size-4" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>
                  <p>First page (Home)</p>
                </TooltipContent>
              </Tooltip>

              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    onClick={() => onPageChange(currentPage - 1)}
                    disabled={currentPage === 1}
                  >
                    <ChevronLeft className="size-4" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>
                  <p>Previous page (←)</p>
                </TooltipContent>
              </Tooltip>

              <div className="flex items-center gap-1 text-sm mx-1">
                <Input
                  type="number"
                  min={1}
                  max={numPages}
                  value={currentPage}
                  onChange={handlePageInputChange}
                  onBlur={handlePageInputBlur}
                  className="w-12 h-7 text-center text-xs px-1 text-foreground"
                />
                <span className="text-muted-foreground text-xs">/ {numPages}</span>
              </div>

              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    onClick={() => onPageChange(currentPage + 1)}
                    disabled={currentPage === numPages}
                  >
                    <ChevronRight className="size-4" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>
                  <p>Next page (→)</p>
                </TooltipContent>
              </Tooltip>

              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    onClick={() => onPageChange(numPages)}
                    disabled={currentPage === numPages}
                  >
                    <SkipForward className="size-4" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>
                  <p>Last page (End)</p>
                </TooltipContent>
              </Tooltip>
            </div>

            <Separator orientation="vertical" className="h-6 mx-1" />

            {/* Zoom Controls */}
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  onClick={() => onScaleChange(scale - 0.25)}
                  disabled={scale <= 0.25}
                >
                  <ZoomOut className="size-4" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                <p>Zoom out (Ctrl+-)</p>
              </TooltipContent>
            </Tooltip>

            <span className="text-xs font-medium w-12 text-center text-muted-foreground">
              {Math.round(scale * 100)}%
            </span>

            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  onClick={() => onScaleChange(scale + 0.25)}
                  disabled={scale >= 4}
                >
                  <ZoomIn className="size-4" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                <p>Zoom in (Ctrl++)</p>
              </TooltipContent>
            </Tooltip>

            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  onClick={() => onScaleChange(1)}
                >
                  <RotateCw className="size-4" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                <p>Reset zoom (100%)</p>
              </TooltipContent>
            </Tooltip>
          </>
        )}

        {/* Spacer */}
        <div className="flex-1" />

        {/* Right side controls */}
        <Separator orientation="vertical" className="h-6 mx-1" />

        {/* Search Button */}
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant={isSearchOpen ? "secondary" : "ghost"}
              size="icon-sm"
              onClick={onToggleSearch}
            >
              <Search className="size-4" />
            </Button>
          </TooltipTrigger>
          <TooltipContent>
            <p>Search (Ctrl+F)</p>
          </TooltipContent>
        </Tooltip>

        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              onClick={onToggleDarkMode}
            >
              {isDarkMode ? <Sun className="size-4" /> : <Moon className="size-4" />}
            </Button>
          </TooltipTrigger>
          <TooltipContent>
            <p>{isDarkMode ? 'Light mode' : 'Dark mode'}</p>
          </TooltipContent>
        </Tooltip>
      </div>
    </TooltipProvider>
  );
}
