export type PinDialogOpen =
  | { action: 'ignore' }
  | { action: 'focus' }
  | { action: 'open' };

/** Decides the Setup control. Changing a PIN stays on the Security menu. */
export function decidePinDialogOpen(input: {
  senderId: number | null;
  controllerId: number | null;
  pinIsSet: boolean;
  pinDialogOpen: boolean;
}): PinDialogOpen {
  if (input.senderId === null || input.senderId !== input.controllerId) return { action: 'ignore' };
  if (input.pinIsSet) return { action: 'ignore' };
  if (input.pinDialogOpen) return { action: 'focus' };
  return { action: 'open' };
}
