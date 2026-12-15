function create() {
  return { get: (u: string) => u };
}
const client = create();
export default client;
