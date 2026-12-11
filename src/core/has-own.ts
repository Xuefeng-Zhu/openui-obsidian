// Lang Core and the renderer use Object.hasOwn, which arrived in iOS 15.4.
// The bundle substitutes this function without modifying the host's Object.
export function openUIHasOwn(value: object, key: PropertyKey) {
  return Object.prototype.hasOwnProperty.call(value, key);
}
