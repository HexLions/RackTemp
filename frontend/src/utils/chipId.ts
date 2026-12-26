// chipId is "0000" + the MAC address reversed, so its last six digits are the
// vendor prefix shared by many boards. Characters 4-11 include the three
// device-specific bytes and match the sensor's setup network name
// ("RackTemp-XXXXXXXX", see shortChipId() in the firmware).
export function shortChipId(chipId: string): string {
  return chipId.slice(4, 12);
}
