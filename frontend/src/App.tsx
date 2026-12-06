import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { Layout } from './components/Layout';
import { ComparePage } from './pages/ComparePage';
import { CoveragePage } from './pages/CoveragePage';
import { MarketMapPage } from './pages/MarketMapPage';
import { MarketOverviewPage } from './pages/MarketOverviewPage';
import { ScreenerPage } from './pages/ScreenerPage';
import { SectorsPage } from './pages/SectorsPage';
import { StockViewPage } from './pages/StockViewPage';
import { AppStateProvider } from './state/AppStateContext';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 45_000,
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
});

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <AppStateProvider>
          <Layout>
            <Routes>
              <Route path="/" element={<MarketOverviewPage />} />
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
    </QueryClientProvider>
  );
}

export default App;
