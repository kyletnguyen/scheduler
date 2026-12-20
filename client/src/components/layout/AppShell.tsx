import { Outlet } from 'react-router-dom';
import Sidebar from './Sidebar';
import { UpdateBanner } from './UpdateStatus';

export default function AppShell() {
  return (
    <div className="flex min-h-screen bg-gray-50">
      <Sidebar />
      <main className="flex-1 p-6 overflow-auto">
        <UpdateBanner />
        <Outlet />
      </main>
    </div>
  );
}
