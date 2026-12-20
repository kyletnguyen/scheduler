import { Outlet, useLocation } from 'react-router-dom';
import Sidebar from './Sidebar';
import { UpdateBanner } from './UpdateStatus';
import ErrorBoundary from './ErrorBoundary';

export default function AppShell() {
  const { pathname } = useLocation();
  return (
    <div className="flex min-h-screen bg-gray-50">
      <Sidebar />
      <main className="flex-1 p-6 overflow-auto">
        <UpdateBanner />
        {/* A crash on one screen shows a message and a way back; changing page clears it */}
        <ErrorBoundary resetKey={pathname}>
          <Outlet />
        </ErrorBoundary>
      </main>
    </div>
  );
}
