import { createBrowserRouter, Navigate } from 'react-router-dom';
import AppLayout from '../layouts/AppLayout';
import LoginPage from '../pages/auth/LoginPage';
import RegisterPage from '../pages/auth/RegisterPage';
import DashboardPage from '../pages/dashboard/DashboardPage';
import InsightsPage from '../pages/insights/InsightsPage';
import ProductsPage from '../pages/products/ProductsPage';
import InventoryPage from '../pages/inventory/InventoryPage';
import SuppliersPage from '../pages/suppliers/SuppliersPage';
import SalesPage from '../pages/sales/SalesPage';

export const router = createBrowserRouter([
  {
    path: '/',
    element: <Navigate to="/dashboard" replace />,
  },
  {
    path: '/login',
    element: <LoginPage />,
  },
  {
    path: '/register',
    element: <RegisterPage />,
  },
  {
    element: <AppLayout />,
    children: [
      {
        path: '/dashboard',
        element: <DashboardPage />,
      },
      {
        path: '/products',
        element: <ProductsPage />,
      },
      {
        path: '/inventory',
        element: <InventoryPage />,
      },
      {
        path: '/suppliers',
        element: <SuppliersPage />,
      },
      {
        path: '/sales',
        element: <SalesPage />,
      },
      {
        path: '/insights',
        element: <InsightsPage />,
      },
    ],
  },
]);

export default router;