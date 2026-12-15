export function make(userId: string) {
  return { id: userId, upper: userId.toUpperCase() };
}
export function other(id: string) {
  return id;
}
