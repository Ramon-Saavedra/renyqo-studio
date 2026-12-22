/** Remove parent test controls when deliberately invoking a fresh protected tool boundary. */
export function publicToolEnvironment(env = process.env) {
  return Object.fromEntries(
    Object.entries(env).filter(
      ([name]) => !/^STUDIO_(JOB_MANIFEST|WRONG_NODE|TEST_TMP)$/i.test(name),
    ),
  );
}
