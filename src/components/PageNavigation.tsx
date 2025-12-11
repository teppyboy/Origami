import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import type { PageNavigationProps } from '../types/pdf';

export function PageNavigation({
  currentPage,
  numPages,
  onPageChange,
}: PageNavigationProps) {
  return (
    <Card className="fixed bottom-6 left-1/2 -translate-x-1/2 flex items-center gap-2 px-3 py-2 shadow-lg bg-card/95 backdrop-blur-sm border">
      <Button
        variant="ghost"
        size="icon-sm"
        onClick={() => onPageChange(currentPage - 1)}
        disabled={currentPage === 1}
      >
        <ChevronLeft className="size-5" />
      </Button>
      
      <span className="text-sm font-medium min-w-20 text-center">
        Page {currentPage} of {numPages}
      </span>
      
      <Button
        variant="ghost"
        size="icon-sm"
        onClick={() => onPageChange(currentPage + 1)}
        disabled={currentPage === numPages}
      >
        <ChevronRight className="size-5" />
      </Button>
    </Card>
  );
}
