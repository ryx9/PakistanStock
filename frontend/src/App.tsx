import { QueryClient, QueryClientProvider, keepPreviousData } from '@tanstack/react-query';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { Layout } from './components/Layout';
import { ComparePage } from './pages/ComparePage';
import { CoveragePage } from './pages/CoveragePage';
import { MarketMapPage } from './pages/MarketMapPage';
import { MarketOverviewPage } from './pages/MarketOverviewPage';
import { OpsPage } from './pages/OpsPage';
import { PicksPage } from './pages/PicksPage';
import { ScreenerPage } from './pages/ScreenerPage';
import { SectorsPage } from './pages/SectorsPage';
import { StockViewPage } from './pages/StockViewPage';
import { TradingPage } from './pages/TradingPage';
import { WatchlistPage } from './pages/WatchlistPage';
import { AppStateProvider } from './state/AppStateContext';
import { ThemeProvider } from './state/ThemeContext';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 5 * 60_000,
      gcTime: 15 * 60_000,
      retry: 1,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
      placeholderData: keepPreviousData,
    },
  },
});

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
      <BrowserRouter>
        <AppStateProvider>
          <Layout>
            <Routes>
              <Route path="/" element={<MarketOverviewPage />} />
              <Route path="/picks" element={<PicksPage />} />
              <Route path="/watchlist" element={<WatchlistPage />} />
              <Route path="/trading" element={<TradingPage />} />
              <Route path="/ops" element={<OpsPage />} />
              <Route path="/map" element={<MarketMapPage />} />
              <Route path="/sectors" element={<SectorsPage />} />
              <Route path="/sectors/:sector" element={<SectorsPage />} />
              <Route path="/stocks" element={<Navigate to="/stocks/OGDC" replace />} />
              <Route path="/stocks/:symbol" element={<StockViewPage />} />
              <Route path="/compare" element={<ComparePage />} />
              <Route path="/screener" element={<ScreenerPage />} />
              <Route path="/coverage" element={<CoveragePage />} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </Layout>
        </AppStateProvider>
      </BrowserRouter>
      </ThemeProvider>
    </QueryClientProvider>
  );
}

export default App;
