/** `pin:set` shape. Login uses `pinShapeOk` and does not call this denylist. */
export const PIN_SET_SHAPE = /^\d{4,12}$/;

/** All-identical digits, such as `0000`, `1111`, and `000000`. */
const ALL_IDENTICAL = /^(\d)\1+$/;

/**
 * True when `pin` is acceptable for `pin:set`: 4 to 12 ASCII digits, not all
 * identical, and neither equal to nor containing a strictly ascending or
 * descending consecutive-digit run of length 4 or more.
 */
export function pinSetAllowed(pin: string): boolean {
  if (!PIN_SET_SHAPE.test(pin)) return false;
  if (ALL_IDENTICAL.test(pin)) return false;
  return !hasConsecutiveRun(pin, 4);
}

function hasConsecutiveRun(pin: string, minLength: number): boolean {
  let ascending = 1;
  let descending = 1;
  for (let i = 1; i < pin.length; i += 1) {
    const diff = pin.charCodeAt(i) - pin.charCodeAt(i - 1);
    if (diff === 1) {
      ascending += 1;
      descending = 1;
    } else if (diff === -1) {
      descending += 1;
      ascending = 1;
    } else {
      ascending = 1;
      descending = 1;
    }
    if (ascending >= minLength || descending >= minLength) return true;
  }
  return false;
}
