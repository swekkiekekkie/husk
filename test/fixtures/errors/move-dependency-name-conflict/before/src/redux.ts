type Write<T, U> = Omit<T, keyof U> & U;
export type Redux<S> = Write<S, { dispatch: () => void }>;
