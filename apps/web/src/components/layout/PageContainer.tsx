import type { ReactNode } from 'react';

export interface PageContainerProps {
  children?: ReactNode;
}

export function PageContainer({ children }: PageContainerProps) {
  return <div>{children}</div>;
}

export default PageContainer;
