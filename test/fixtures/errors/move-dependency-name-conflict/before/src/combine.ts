type Write<T, U> = T & U;
export type Combined<A, B> = Write<A, B>;
