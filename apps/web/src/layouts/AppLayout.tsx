import { Outlet } from 'react-router-dom';
import Header from '../components/layout/Header';
import Sidebar from '../components/layout/Sidebar';
import PageContainer from '../components/layout/PageContainer';

export function AppLayout() {
  return (
    <div>
      <Sidebar />
      <div>
        <Header />
        <PageContainer>
          <Outlet />
        </PageContainer>
      </div>
    </div>
  );
}

export default AppLayout;
