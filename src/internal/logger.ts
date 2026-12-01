export type Logger = {
  info(message: string): void;
  warning(message: string): void;
  debug(message: string): void;
  group?<T>(name: string, fn: () => Promise<T>): Promise<T>;
};
