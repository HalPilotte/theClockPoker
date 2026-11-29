export const PRINTER_NETWORK_PORT = 9100;
export const PRINTER_DEFAULT_TRANSPORT = 'none' as const;

export function printerConfig(): { transport: typeof PRINTER_DEFAULT_TRANSPORT; port: typeof PRINTER_NETWORK_PORT } {
  return { transport: PRINTER_DEFAULT_TRANSPORT, port: PRINTER_NETWORK_PORT };
}
