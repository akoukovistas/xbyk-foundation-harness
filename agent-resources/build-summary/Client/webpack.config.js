const webpackMerge = require("webpack-merge");

const baseWebpackConfig = require("@kentico/xperience-webpack-config");

module.exports = (opts, argv) => {
  const baseConfig = (webpackConfigEnv, argv) => {
    return baseWebpackConfig({
      // Organization and project name. Must match RegisterClientModule(org, project)
      // on the backend and AdminOrgName/ProjectName in the .csproj - used to resolve
      // lazily-loaded chunks at runtime.
      orgName: "kfb",
      projectName: "build-summary",
      webpackConfigEnv: webpackConfigEnv,
      argv: argv,
    });
  };

  const projectConfig = {
    module: {
      rules: [
        {
          test: /\.(js|ts)x?$/,
          exclude: [/node_modules/],
          loader: "babel-loader",
        },
      ],
    },
    output: {
      clean: true
    },
  };

  return webpackMerge.merge(projectConfig, baseConfig(opts, argv));
};
