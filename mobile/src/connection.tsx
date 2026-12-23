import * as SecureStore from "expo-secure-store";
import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { ApiClient } from "./api/client";

const SERVER_KEY = "controller.server-url";
const TOKEN_KEY = "controller.device-token";

interface ConnectionValue {
  readonly loading: boolean;
  readonly serverUrl?: string;
  readonly token?: string;
  readonly client?: ApiClient;
  pair(serverUrl: string, code: string, name: string): Promise<void>;
  disconnect(): Promise<void>;
}

const ConnectionContext = createContext<ConnectionValue | undefined>(undefined);

export function ConnectionProvider({ children }: React.PropsWithChildren): React.JSX.Element {
  const [loading, setLoading] = useState(true);
  const [serverUrl, setServerUrl] = useState<string>();
  const [token, setToken] = useState<string>();

  useEffect(() => {
    void Promise.all([SecureStore.getItemAsync(SERVER_KEY), SecureStore.getItemAsync(TOKEN_KEY)]).then(([savedUrl, savedToken]) => {
      setServerUrl(savedUrl ?? undefined);
      setToken(savedToken ?? undefined);
    }).finally(() => setLoading(false));
  }, []);

  const pair = useCallback(async (inputUrl: string, code: string, name: string) => {
    const unauthenticated = new ApiClient(inputUrl);
    const paired = await unauthenticated.pair(code, name);
    await SecureStore.setItemAsync(SERVER_KEY, unauthenticated.baseUrl, { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK });
    await SecureStore.setItemAsync(TOKEN_KEY, paired.token, { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK });
    setServerUrl(unauthenticated.baseUrl);
    setToken(paired.token);
  }, []);

  const disconnect = useCallback(async () => {
    await SecureStore.deleteItemAsync(TOKEN_KEY);
    setToken(undefined);
  }, []);

  const client = useMemo(() => serverUrl && token ? new ApiClient(serverUrl, token) : undefined, [serverUrl, token]);
  const value = useMemo(() => ({ loading, serverUrl, token, client, pair, disconnect }), [loading, serverUrl, token, client, pair, disconnect]);
  return <ConnectionContext.Provider value={value}>{children}</ConnectionContext.Provider>;
}

export function useConnection(): ConnectionValue {
  const value = useContext(ConnectionContext);
  if (!value) throw new Error("useConnection must be used inside ConnectionProvider.");
  return value;
}
