import { useState, useEffect, useRef, useCallback, forwardRef, useImperativeHandle } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { X, ChevronUp, ChevronDown, Search, Loader2 } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

// Search now returns just page numbers (simplified from backend)
interface SearchResults {
    total: number;
    pages: number[];  // Just page numbers, no match details
    query: string;
}

interface SearchBoxProps {
    isOpen: boolean;
    onClose: () => void;
    onNavigateToPage: (page: number) => void;
    pdfLoaded: boolean;
}

export interface SearchBoxHandle {
    focus: () => void;
}

export const SearchBox = forwardRef<SearchBoxHandle, SearchBoxProps>(({ isOpen, onClose, onNavigateToPage, pdfLoaded }, ref) => {
    const [query, setQuery] = useState('');
    const [results, setResults] = useState<SearchResults | null>(null);
    const [currentMatchIndex, setCurrentMatchIndex] = useState(0);
    const [isSearching, setIsSearching] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [isSearchReady, setIsSearchReady] = useState(false);
    const [isCheckingReady, setIsCheckingReady] = useState(false);
    const inputRef = useRef<HTMLInputElement>(null);

    // Expose focus method
    useImperativeHandle(ref, () => ({
        focus: () => {
            if (inputRef.current) {
                inputRef.current.focus();
                inputRef.current.select();
            }
        }
    }));

    // Poll for search readiness when PDF is loaded but search isn't ready
    useEffect(() => {
        if (!pdfLoaded || isSearchReady) return;

        setIsCheckingReady(true);
        
        const checkReady = async () => {
            try {
                const ready = await invoke<boolean>('is_search_ready');
                if (ready) {
                    setIsSearchReady(true);
                    setIsCheckingReady(false);
                }
            } catch (err) {
                console.error('[SearchBox] Error checking search ready:', err);
            }
        };

        // Check immediately
        checkReady();

        // Then poll every 2 seconds
        const interval = setInterval(checkReady, 2000);

        return () => clearInterval(interval);
    }, [pdfLoaded, isSearchReady]);

    // Reset search ready when PDF changes
    useEffect(() => {
        if (!pdfLoaded) {
            setIsSearchReady(false);
        }
    }, [pdfLoaded]);

    // Focus input when opened
    useEffect(() => {
        if (isOpen && inputRef.current) {
            inputRef.current.focus();
            inputRef.current.select();
        }
    }, [isOpen]);

    // Perform search
    const performSearch = useCallback(async (searchQuery: string) => {
        console.log('[SearchBox] performSearch called with query:', searchQuery);
        console.log('[SearchBox] pdfLoaded:', pdfLoaded, 'isSearchReady:', isSearchReady);

        if (!searchQuery.trim() || !pdfLoaded) {
            console.log('[SearchBox] Search aborted - empty query or PDF not loaded');
            setResults(null);
            setCurrentMatchIndex(0);
            return;
        }

        // If search isn't ready yet, show a message
        if (!isSearchReady) {
            setError('Text extraction in progress. Please wait...');
            return;
        }

        setIsSearching(true);
        setError(null);

        try {
            console.log('[SearchBox] Invoking search_pdf...');
            const searchResults = await invoke<SearchResults>('search_pdf', {
                query: searchQuery,
                options: { max_results: 1000 }
            });

            console.log('[SearchBox] Search results:', searchResults);
            console.log('[SearchBox] Total pages with matches:', searchResults.total);
            console.log('[SearchBox] Pages:', searchResults.pages);

            setResults(searchResults);
            setCurrentMatchIndex(0);

            // Navigate to first page with match
            if (searchResults.pages.length > 0) {
                const firstPage = searchResults.pages[0];
                console.log('[SearchBox] Navigating to first matching page:', firstPage);
                onNavigateToPage(firstPage);
            } else {
                console.log('[SearchBox] No matches found');
            }
        } catch (err) {
            console.error('[SearchBox] Search error:', err);
            setError(err instanceof Error ? err.message : String(err));
            setResults(null);
        } finally {
            setIsSearching(false);
        }
    }, [pdfLoaded, isSearchReady, onNavigateToPage]);

    // Handle query change - just update the state, no auto-search
    const handleQueryChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        setQuery(e.target.value);
    };

    // Navigate to next match
    const goToNextMatch = useCallback(() => {
        if (!results || results.pages.length === 0) return;

        const nextIndex = (currentMatchIndex + 1) % results.pages.length;
        setCurrentMatchIndex(nextIndex);

        const page = results.pages[nextIndex];
        onNavigateToPage(page);
    }, [results, currentMatchIndex, onNavigateToPage]);

    // Navigate to previous match
    const goToPrevMatch = useCallback(() => {
        if (!results || results.pages.length === 0) return;

        const prevIndex = (currentMatchIndex - 1 + results.pages.length) % results.pages.length;
        setCurrentMatchIndex(prevIndex);

        const page = results.pages[prevIndex];
        onNavigateToPage(page);
    }, [results, currentMatchIndex, onNavigateToPage]);

    // Handle keyboard shortcuts
    const handleKeyDown = (e: React.KeyboardEvent) => {
        if (e.key === 'Escape') {
            onClose();
        } else if (e.key === 'Enter') {
            e.preventDefault();
            // Check if we need to perform a new search (no results OR query changed)
            const needsNewSearch = !results || results.query !== query;

            if (needsNewSearch) {
                // Perform new search
                console.log('[SearchBox] Enter pressed - performing new search');
                performSearch(query);
            } else if (e.shiftKey) {
                // Shift+Enter: previous match
                goToPrevMatch();
            } else {
                // Enter: next match
                goToNextMatch();
            }
        } else if (e.key === 'F3') {
            e.preventDefault();
            if (e.shiftKey) {
                goToPrevMatch();
            } else {
                goToNextMatch();
            }
        }
    };



    if (!isOpen) return null;

    return (
        <div
            className={cn(
                "absolute top-12 right-4 z-50",
                "bg-background border border-border rounded-lg shadow-lg",
                "flex items-center gap-2 p-2"
            )}
            onKeyDown={handleKeyDown}
        >
            <Search className="size-4 text-muted-foreground" />

            <Input
                ref={inputRef}
                type="text"
                placeholder="Search in PDF..."
                value={query}
                onChange={handleQueryChange}
                className="w-64 h-8 text-sm"
            />

            {/* Results count / Status */}
            <div className="text-xs text-muted-foreground min-w-24 text-center">
                {isCheckingReady ? (
                    <span className="flex items-center gap-1">
                        <Loader2 className="size-3 animate-spin" />
                        <span>Indexing...</span>
                    </span>
                ) : isSearching ? (
                    <span>Searching...</span>
                ) : error ? (
                    <span className="text-destructive text-[10px]">{error}</span>
                ) : results ? (
                    results.total > 0 ? (
                        <span>{currentMatchIndex + 1} / {results.total}</span>
                    ) : (
                        <span className="text-destructive">No results</span>
                    )
                ) : !isSearchReady && pdfLoaded ? (
                    <span className="flex items-center gap-1">
                        <Loader2 className="size-3 animate-spin" />
                        <span>Indexing...</span>
                    </span>
                ) : null}
            </div>

            {/* Navigation buttons */}
            <div className="flex gap-0.5">
                <Button
                    variant="ghost"
                    size="icon-sm"
                    onClick={goToPrevMatch}
                    disabled={!results || results.total === 0}
                    title="Previous match (Shift+Enter)"
                >
                    <ChevronUp className="size-4" />
                </Button>
                <Button
                    variant="ghost"
                    size="icon-sm"
                    onClick={goToNextMatch}
                    disabled={!results || results.total === 0}
                    title="Next match (Enter)"
                >
                    <ChevronDown className="size-4" />
                </Button>
            </div>

            {/* Close button */}
            <Button
                variant="ghost"
                size="icon-sm"
                onClick={onClose}
                title="Close (Escape)"
            >
                <X className="size-4" />
            </Button>

            {/* Error display */}
            {
                error && (
                    <div className="absolute top-full left-0 right-0 mt-1 p-2 bg-destructive/10 text-destructive text-xs rounded">
                        {error}
                    </div>
                )
            }
        </div >
    );
});
