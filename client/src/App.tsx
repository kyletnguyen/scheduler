import { BrowserRouter, Routes, Route } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Toaster } from 'react-hot-toast';
import AppShell from './components/layout/AppShell';
import MonthGrid from './components/calendar/MonthGrid';
import EmployeeList from './components/employees/EmployeeList';
import StationList from './components/stations/StationList';
import HelpPage from './components/help/HelpPage';
import SendPage from './components/send/SendPage';
import ReviewPage from './components/review/ReviewPage';
import RulesPage from './components/rules/RulesPage';
import EmployeeProfilePage from './components/employees/EmployeeProfilePage';
import DayBoardPage from './components/day/DayBoardPage';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { refetchOnWindowFocus: false, retry: 1 },
  },
});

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
            <Route path="/review" element={<ReviewPage />} />
            <Route path="/rules" element={<RulesPage />} />
            <Route path="/employees/:id" element={<EmployeeProfilePage />} />
            <Route path="/day/:date" element={<DayBoardPage />} />
          </Route>
        </Routes>
      </BrowserRouter>
      <Toaster position="bottom-right" />
    </QueryClientProvider>
  );
}
