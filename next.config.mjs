/** @type {import("next").NextConfig} */
const nextConfig = {
  env: { PROMPTSHIP_RELEASE: process.env.PROMPTSHIP_RELEASE || "" },
  basePath: "/promptship",
  poweredByHeader: false,
};

export default nextConfig;
