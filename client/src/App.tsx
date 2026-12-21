import { BrowserRouter, Routes, Route, Navigate, useSearchParams } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Toaster } from 'react-hot-toast';
import AppShell from './components/layout/AppShell';
import MonthGrid from './components/calendar/MonthGrid';
import EmployeeList from './components/employees/EmployeeList';
import StationList from './components/stations/StationList';
import HelpPage from './components/help/HelpPage';
import SendPage from './components/send/SendPage';
import EmployeeProfilePage from './components/employees/EmployeeProfilePage';
import DayBoardPage from './components/day/DayBoardPage';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { refetchOnWindowFocus: false, retry: 1 },
  },
});

/** The old Generate & review page: drafts now open on the month view (/review?month= links still work). */
function ReviewRedirect() {
  const [sp] = useSearchParams();
  const m = sp.get('month');
  return <Navigate to={m && /^\d{4}-\d{2}$/.test(m) ? `/?month=${m}` : '/'} replace />;
}

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <Routes>
          <Route element={<AppShell />}>
            <Route path="/" element={<MonthGrid />} />
            <Route path="/employees" element={<EmployeeList />} />
            <Route path="/stations" element={<StationList />} />
            <Route path="/help" element={<HelpPage />} />
            <Route path="/send" element={<SendPage />} />
            <Route path="/review" element={<ReviewRedirect />} />
            {/* The Rules page is gone: policies live on Stations & codes, the rule list in Help */}
            <Route path="/rules" element={<Navigate to="/stations" replace />} />
            <Route path="/employees/:id" element={<EmployeeProfilePage />} />
            <Route path="/day/:date" element={<DayBoardPage />} />
          </Route>
        </Routes>
      </BrowserRouter>
      <Toaster position="bottom-right" />
    </QueryClientProvider>
  );
}
