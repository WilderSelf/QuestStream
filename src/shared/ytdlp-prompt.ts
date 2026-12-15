/**
 * The first-time "update automatically" question. `current` is the saved choice
 * (undefined = never asked). While it is undefined, any button press saves the
 * checkbox state, so the question shows once. Returns undefined when nothing needs saving.
 */
export function firstTimeAutoChoice(
  current: boolean | undefined,
  checked: boolean
): boolean | undefined {
  return current === undefined ? checked : undefined
}
