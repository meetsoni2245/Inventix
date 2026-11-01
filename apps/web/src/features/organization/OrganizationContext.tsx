import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ReactNode } from "react";
import { getMyOrganizations } from "../../services/api/organizations";
import { ApiError } from "../../lib/api";
import type { OrganizationMembership } from "../../types";
import { useAuth } from "../auth/AuthContext";
import {
  resolveOrganizationSelection,
  type OrganizationContextStatus,
} from "./selection";

export interface OrganizationContextValue {
  memberships: OrganizationMembership[];
  selectedOrganization: OrganizationMembership | null;
  status: OrganizationContextStatus;
  selectOrganization: (organizationId: string) => boolean;
  refreshOrganizations: () => Promise<void>;
}

const OrganizationContext = createContext<OrganizationContextValue | undefined>(
  undefined,
);

export function OrganizationProvider({ children }: { children: ReactNode }) {
  const { isAuthenticated, token, user } = useAuth();
  const [memberships, setMemberships] = useState<OrganizationMembership[]>([]);
  const [selectedOrganizationId, setSelectedOrganizationId] = useState<
    string | null
  >(null);
  const [status, setStatus] = useState<OrganizationContextStatus>("loading");
  const selectedOrganizationIdRef = useRef<string | null>(null);
  const requestIdRef = useRef(0);

  selectedOrganizationIdRef.current = selectedOrganizationId;

  const loadOrganizations = useCallback(
    async (requestedOrganizationId: string | null): Promise<void> => {
      const requestId = ++requestIdRef.current;
      if (!isAuthenticated || !token || !user) {
        setMemberships([]);
        selectedOrganizationIdRef.current = null;
        setSelectedOrganizationId(null);
        setStatus("unauthenticated");
        return;
      }

      setStatus("loading");
      try {
        const availableMemberships = await getMyOrganizations();
        if (requestId !== requestIdRef.current) return;

        const selection = resolveOrganizationSelection(
          availableMemberships,
          requestedOrganizationId,
        );
        setMemberships(availableMemberships);
        selectedOrganizationIdRef.current = selection.selectedOrganizationId;
        setSelectedOrganizationId(selection.selectedOrganizationId);
        setStatus(selection.status);
      } catch (error) {
        if (requestId !== requestIdRef.current) return;
        setMemberships([]);
        selectedOrganizationIdRef.current = null;
        setSelectedOrganizationId(null);
        setStatus(
          error instanceof ApiError && error.status === 401
            ? "unauthorized"
            : "error",
        );
      }
    },
    [isAuthenticated, token, user],
  );

  useEffect(() => {
    selectedOrganizationIdRef.current = null;
    setMemberships([]);
    setSelectedOrganizationId(null);
    void loadOrganizations(null);
    return () => {
      requestIdRef.current += 1;
    };
  }, [loadOrganizations]);

  const selectOrganization = useCallback(
    (organizationId: string): boolean => {
      const selection = resolveOrganizationSelection(
        memberships,
        organizationId,
      );
      if (
        selection.status !== "ready" ||
        selection.selectedOrganizationId !== organizationId
      ) {
        return false;
      }
      selectedOrganizationIdRef.current = organizationId;
      setSelectedOrganizationId(organizationId);
      setStatus("ready");
      return true;
    },
    [memberships],
  );

  const refreshOrganizations = useCallback(
    () => loadOrganizations(selectedOrganizationIdRef.current),
    [loadOrganizations],
  );

  const selectedOrganization =
    memberships.find(
      ({ organizationId }) => organizationId === selectedOrganizationId,
    ) ?? null;

  const value = useMemo<OrganizationContextValue>(
    () => ({
      memberships,
      selectedOrganization,
      status,
      selectOrganization,
      refreshOrganizations,
    }),
    [
      memberships,
      selectedOrganization,
      status,
      selectOrganization,
      refreshOrganizations,
    ],
  );

  return (
    <OrganizationContext.Provider value={value}>
      {children}
    </OrganizationContext.Provider>
  );
}

export function useOrganization(): OrganizationContextValue {
  const context = useContext(OrganizationContext);
  if (!context) {
    throw new Error(
      "useOrganization must be used within an OrganizationProvider",
    );
  }
  return context;
}
