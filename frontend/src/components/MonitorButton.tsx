import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Star } from 'lucide-react';
import { api } from '../api';

export function MonitorButton({
  symbol,
  compact = false,
}: {
  symbol: string;
  compact?: boolean;
}) {
  const queryClient = useQueryClient();
  const sym = symbol.trim().toUpperCase();

  const { data } = useQuery({
    queryKey: ['watchlist-enriched'],
    queryFn: () => api.watchlistEnriched(),
    staleTime: 15_000,
  });

  const isWatched = Boolean(data?.items.some((i) => i.symbol === sym));

  const toggleMutation = useMutation({
    mutationFn: async () => {
      if (isWatched) {
        await api.removeWatchlist(sym);
      } else {
        await api.addWatchlist(sym);
      }
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['watchlist-enriched'] });
    },
  });

  return (
    <button
      type="button"
      disabled={toggleMutation.isPending}
      onClick={(e) => {
        e.stopPropagation();
        toggleMutation.mutate();
      }}
      title={isWatched ? `Remove ${sym} from Monitor` : `Monitor ${sym}`}
      aria-pressed={isWatched}
      className={`h-8 px-2.5 text-[12px] inline-flex items-center gap-1 whitespace-nowrap disabled:opacity-50 ${
        isWatched ? 'terminal-btn-primary' : 'terminal-btn'
      }`}
    >
      <Star className={`w-3.5 h-3.5 ${isWatched ? 'fill-current' : ''}`} />
      {!compact && <span>{isWatched ? 'Monitoring' : 'Monitor'}</span>}
    </button>
  );
}
