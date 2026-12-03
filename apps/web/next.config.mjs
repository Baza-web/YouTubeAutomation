/** @type {import('next').NextConfig} */
const nextConfig = {
  transpilePackages: ['@baza/api', '@baza/shared'],
  outputFileTracingRoot: new URL('../../', import.meta.url).pathname,
  serverExternalPackages: ['@prisma/client'],
  webpack(config) {
    // @baza/api's source uses NodeNext-style ".js" import specifiers that
    // resolve to sibling ".ts" files (tsx/node handle this natively);
    // webpack needs to be told the same mapping explicitly.
    config.resolve.extensionAlias = {
      '.js': ['.js', '.ts'],
      '.jsx': ['.jsx', '.tsx'],
    };
    return config;
  },
};

export default nextConfig;
