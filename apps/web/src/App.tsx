import { RouterProvider } from 'react-router-dom';
import { AuthProvider } from './features/auth/AuthContext';
import { OrganizationProvider } from './features/organization/OrganizationContext';
import { router } from './routes';

export default function App() {
  return (
    <AuthProvider>
      <OrganizationProvider>
        <RouterProvider router={router} />
      </OrganizationProvider>
    </AuthProvider>
  );
}