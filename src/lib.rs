use std::{env, fs};

use zed_extension_api::{
    self as zed, DebugAdapterBinary, DebugConfig, DebugRequest, DebugScenario, DebugTaskDefinition,
    DownloadedFileType, LanguageServerId, LanguageServerInstallationStatus,
    StartDebuggingRequestArguments, StartDebuggingRequestArgumentsRequest, TaskTemplate, Worktree,
    serde_json::{Map, Value, json},
    settings::LspSettings,
};

const SERVER: &str = "bun";
const ADAPTER: &str = "Bun";
const RUNNER_VARIABLE: &str = "$ZED_CUSTOM_TYPESCRIPT_RUNNER";
const RELEASES: &str = "https://github.com/bfmatei/zed-bun/releases/download";
const ASSET: &str = "zed-bun.js";
const VERSION: &str = env!("CARGO_PKG_VERSION");
const BUNDLE_PREFIX: &str = "zed-bun-";
const PARTIAL_SUFFIX: &str = ".part";
const CONFIG_NAME: &str = "zed-bun.bunfig.toml";
const NO_ENV_FILE: &str = "--no-env-file";

const SHELL_SYNTAX: &[char] = &[
    '|', '&', ';', '<', '>', '(', ')', '$', '`', '\\', '"', '\'', '*', '?',
];

struct BunExtension {
    bundle: Option<String>,
}

impl BunExtension {
    fn bun_args(
        &mut self,
        mode: &str,
        local: Option<String>,
        server: Option<&LanguageServerId>,
    ) -> zed::Result<Vec<String>> {
        let directory = env::current_dir()
            .map_err(|error| format!("reading the extension's directory: {error}"))?;

        write_if_changed(CONFIG_NAME, "")?;

        let bundle = match local {
            Some(path) => path,
            None => self.fetch_bundle(server)?,
        };

        let config = directory.join(CONFIG_NAME).to_string_lossy().into_owned();

        Ok(bundle_args(&config, bundle, mode))
    }

    fn fetch_bundle(&mut self, server: Option<&LanguageServerId>) -> zed::Result<String> {
        let name = format!("{BUNDLE_PREFIX}v{VERSION}.js");

        let path = env::current_dir()
            .map_err(|error| format!("reading the extension's directory: {error}"))?
            .join(&name)
            .to_string_lossy()
            .into_owned();

        if self.bundle.as_deref() == Some(path.as_str()) && fs::metadata(&name).is_ok() {
            return Ok(path);
        }

        if fs::metadata(&name).is_err() {
            let url = format!("{RELEASES}/v{VERSION}/{ASSET}");

            if let Some(server) = server {
                zed::set_language_server_installation_status(
                    server,
                    &LanguageServerInstallationStatus::Downloading,
                );
            }

            let partial = format!("{name}{PARTIAL_SUFFIX}");

            fs::remove_file(&partial).ok();

            let downloaded = zed::download_file(&url, &partial, DownloadedFileType::Uncompressed)
                .and_then(|()| {
                    fs::rename(&partial, &name)
                        .map_err(|error| format!("renaming {partial}: {error}"))
                });

            if let Err(error) = downloaded {
                fs::remove_file(&partial).ok();

                let message = format!(
                    "Downloading {url} failed ({error}). The Development section of the README says how to run a bundle built locally."
                );

                if let Some(server) = server {
                    zed::set_language_server_installation_status(
                        server,
                        &LanguageServerInstallationStatus::Failed(message.clone()),
                    );
                }

                return Err(message);
            }

            if let Some(server) = server {
                zed::set_language_server_installation_status(
                    server,
                    &LanguageServerInstallationStatus::None,
                );
            }

            remove_other_bundles(&name);
        }

        self.bundle = Some(path.clone());

        Ok(path)
    }
}

fn bundle_args(config: &str, bundle: String, mode: &str) -> Vec<String> {
    vec![
        NO_ENV_FILE.to_string(),
        format!("--config={config}"),
        bundle,
        mode.to_string(),
    ]
}

fn remove_other_bundles(keep: &str) {
    let Ok(entries) = fs::read_dir(".") else {
        return;
    };

    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let is_bundle = name.ends_with(".js") || name.ends_with(&format!(".js{PARTIAL_SUFFIX}"));

        if name.starts_with(BUNDLE_PREFIX) && is_bundle && name != keep {
            fs::remove_file(entry.path()).ok();
        }
    }
}

fn write_if_changed(name: &str, text: &str) -> zed::Result<()> {
    if fs::read_to_string(name).ok().as_deref() == Some(text) {
        return Ok(());
    }

    fs::write(name, text).map_err(|error| format!("writing {name}: {error}"))
}

fn read_settings(worktree: &Worktree) -> LspSettings {
    LspSettings::for_worktree(SERVER, worktree).unwrap_or_default()
}

fn runtime_path(settings: &LspSettings) -> Option<String> {
    settings
        .settings
        .as_ref()
        .and_then(|value| value.pointer("/runtime/path"))
        .and_then(Value::as_str)
        .filter(|path| !path.is_empty())
        .map(str::to_string)
}

fn find_bun(settings: &LspSettings, worktree: &Worktree) -> zed::Result<String> {
    runtime_path(settings)
        .or_else(|| worktree.which("bun"))
        .ok_or_else(|| {
            "Bun is not on the PATH of the project's shell: set lsp.bun.settings.runtime.path"
                .to_string()
        })
}

fn is_debugger_on(settings: &LspSettings) -> bool {
    settings
        .settings
        .as_ref()
        .and_then(|value| value.pointer("/debugger/enabled"))
        .and_then(Value::as_bool)
        .unwrap_or(true)
}

fn environment(settings: &LspSettings, worktree: &Worktree) -> Vec<(String, String)> {
    let mut env = worktree.shell_env();

    if let Some(extra) = settings
        .binary
        .as_ref()
        .and_then(|binary| binary.env.clone())
    {
        env.retain(|(name, _)| !extra.contains_key(name));
        env.extend(extra);
    }

    env
}

fn bun_command(command: &str, args: &[String]) -> Option<(Option<String>, Vec<String>)> {
    let mut words = command.split_whitespace();
    let program = words.next()?;
    let rest: Vec<String> = words.map(str::to_string).collect();
    let file_name = program.rsplit(&['/', '\\'][..]).next().unwrap_or(program);
    let is_bun = file_name.eq_ignore_ascii_case("bun") || file_name.eq_ignore_ascii_case("bun.exe");

    let runtime = if program == RUNNER_VARIABLE || (is_bun && file_name == program) {
        None
    } else if is_bun {
        Some(program.to_string())
    } else {
        return None;
    };

    if rest.iter().any(|word| word.contains(SHELL_SYNTAX)) {
        return None;
    }

    let args = rest
        .into_iter()
        .chain(args.iter().map(|arg| unquote(arg)))
        .collect();

    Some((runtime, args))
}

fn unquote(arg: &str) -> String {
    arg.strip_prefix('"')
        .and_then(|inner| inner.strip_suffix('"'))
        .unwrap_or(arg)
        .to_string()
}

fn env_object(env: &[(String, String)]) -> Value {
    Value::Object(
        env.iter()
            .map(|(name, value)| (name.clone(), Value::String(value.clone())))
            .collect::<Map<_, _>>(),
    )
}

fn request_kind(config: &Value) -> zed::Result<StartDebuggingRequestArgumentsRequest> {
    match config.get("request").and_then(Value::as_str) {
        Some("launch") => Ok(StartDebuggingRequestArgumentsRequest::Launch),
        Some("attach") => Ok(StartDebuggingRequestArgumentsRequest::Attach),
        _ => Err("A Bun debug scenario needs \"request\": \"launch\" or \"attach\"".to_string()),
    }
}

impl zed::Extension for BunExtension {
    fn new() -> Self {
        Self { bundle: None }
    }

    fn language_server_command(
        &mut self,
        language_server_id: &LanguageServerId,
        worktree: &Worktree,
    ) -> zed::Result<zed::Command> {
        if language_server_id.as_ref() != SERVER {
            return Err(format!(
                "This extension has no language server called {language_server_id}"
            ));
        }

        let settings = read_settings(worktree);

        Ok(zed::Command {
            command: find_bun(&settings, worktree)?,
            args: self.bun_args("lsp", None, Some(language_server_id))?,
            env: environment(&settings, worktree),
        })
    }

    fn language_server_initialization_options(
        &mut self,
        _language_server_id: &LanguageServerId,
        worktree: &Worktree,
    ) -> zed::Result<Option<Value>> {
        Ok(read_settings(worktree).settings)
    }

    fn language_server_workspace_configuration(
        &mut self,
        _language_server_id: &LanguageServerId,
        worktree: &Worktree,
    ) -> zed::Result<Option<Value>> {
        Ok(read_settings(worktree).settings)
    }

    fn get_dap_binary(
        &mut self,
        adapter_name: String,
        config: DebugTaskDefinition,
        user_provided_debug_adapter_path: Option<String>,
        worktree: &Worktree,
    ) -> zed::Result<DebugAdapterBinary> {
        if adapter_name != ADAPTER {
            return Err(format!(
                "This extension has no debug adapter called {adapter_name}"
            ));
        }

        let settings = read_settings(worktree);

        if !is_debugger_on(&settings) {
            return Err("The Bun debugger is off: lsp.bun.settings.debugger.enabled".to_string());
        }

        let bun = find_bun(&settings, worktree)?;

        let mut configuration: Value = zed::serde_json::from_str(&config.config)
            .map_err(|error| format!("The debug scenario is not valid JSON: {error}"))?;

        let request = request_kind(&configuration)?;

        if let Some(object) = configuration.as_object_mut() {
            object
                .entry("cwd")
                .or_insert_with(|| Value::String(worktree.root_path()));

            object
                .entry("runtime")
                .or_insert_with(|| Value::String(bun.clone()));
        }

        Ok(DebugAdapterBinary {
            command: Some(bun),
            arguments: self.bun_args("dap", user_provided_debug_adapter_path, None)?,
            envs: environment(&settings, worktree),
            cwd: Some(worktree.root_path()),
            connection: None,
            request_args: StartDebuggingRequestArguments {
                configuration: configuration.to_string(),
                request,
            },
        })
    }

    fn dap_request_kind(
        &mut self,
        _adapter_name: String,
        config: Value,
    ) -> zed::Result<StartDebuggingRequestArgumentsRequest> {
        request_kind(&config)
    }

    fn dap_config_to_scenario(&mut self, config: DebugConfig) -> zed::Result<DebugScenario> {
        let DebugRequest::Launch(launch) = config.request else {
            return Err("Bun attaches by the inspector's url, not a process id: add an attach scenario with a url to .zed/debug.json".to_string());
        };

        let mut scenario = json!({
            "request": "launch",
            "program": launch.program,
            "args": launch.args,
            "env": env_object(&launch.envs),
            "stopOnEntry": config.stop_on_entry.unwrap_or(false),
        });

        if let (Some(cwd), Some(object)) = (launch.cwd, scenario.as_object_mut()) {
            object.insert("cwd".to_string(), Value::String(cwd));
        }

        Ok(DebugScenario {
            label: config.label,
            adapter: config.adapter,
            build: None,
            config: scenario.to_string(),
            tcp_connection: None,
        })
    }

    fn dap_locator_create_scenario(
        &mut self,
        _locator_name: String,
        build_task: TaskTemplate,
        resolved_label: String,
        debug_adapter_name: String,
    ) -> Option<DebugScenario> {
        if debug_adapter_name != ADAPTER {
            return None;
        }

        let (runtime, runtime_args) = bun_command(&build_task.command, &build_task.args)?;

        let mut config = json!({
            "request": "launch",
            "runtimeArgs": runtime_args,
            "env": env_object(&build_task.env),
        });

        let object = config.as_object_mut()?;

        if let Some(runtime) = runtime {
            object.insert("runtime".to_string(), Value::String(runtime));
        }

        if let Some(cwd) = build_task.cwd {
            object.insert("cwd".to_string(), Value::String(cwd));
        }

        Some(DebugScenario {
            label: resolved_label,
            adapter: ADAPTER.to_string(),
            build: None,
            config: config.to_string(),
            tcp_connection: None,
        })
    }
}

zed::register_extension!(BunExtension);

#[cfg(test)]
mod tests {
    use super::*;

    fn strings(values: &[&str]) -> Vec<String> {
        values.iter().map(|value| value.to_string()).collect()
    }

    fn lsp_settings(settings: Value) -> LspSettings {
        zed::serde_json::from_value(json!({
            "binary": { "path": "/opt/node", "arguments": ["server.js"] },
            "settings": settings,
        }))
        .unwrap()
    }

    #[test]
    fn keeps_the_env_files_and_bunfig_of_the_project_out_of_the_server() {
        assert_eq!(
            bundle_args(
                "/work/zed-bun.bunfig.toml",
                "/work/zed-bun.js".to_string(),
                "lsp"
            ),
            strings(&[
                "--no-env-file",
                "--config=/work/zed-bun.bunfig.toml",
                "/work/zed-bun.js",
                "lsp"
            ])
        );
    }

    #[test]
    fn reads_the_bun_to_run_from_its_own_setting() {
        assert_eq!(
            runtime_path(&lsp_settings(
                json!({ "runtime": { "path": "/opt/bun/bin/bun" } })
            )),
            Some("/opt/bun/bin/bun".to_string())
        );
    }

    #[test]
    fn leaves_the_program_zed_starts_itself_alone() {
        for settings in [
            json!(null),
            json!({}),
            json!({ "runtime": {} }),
            json!({ "runtime": { "path": "" } }),
            json!({ "server": { "path": "/dist/zed-bun.js" } }),
        ] {
            assert_eq!(runtime_path(&lsp_settings(settings)), None);
        }
    }

    #[test]
    fn reads_zed_bun_test_tasks() {
        let args = strings(&["test", "--test-name-pattern", "\"adds\"", "$ZED_FILE"]);

        assert_eq!(
            bun_command("bun", &args),
            Some((
                None,
                strings(&["test", "--test-name-pattern", "adds", "$ZED_FILE"])
            ))
        );
    }

    #[test]
    fn reads_a_command_line_with_no_shell_syntax() {
        assert_eq!(
            bun_command("bun run check", &[]),
            Some((None, strings(&["run", "check"])))
        );

        assert_eq!(bun_command("bun run a && bun run b", &[]), None);
    }

    #[test]
    fn keeps_a_bun_path_and_reads_the_script_runner_as_bun() {
        assert_eq!(
            bun_command("/opt/homebrew/bin/bun", &strings(&["run", "dev"])),
            Some((
                Some("/opt/homebrew/bin/bun".to_string()),
                strings(&["run", "dev"])
            ))
        );

        assert_eq!(
            bun_command(RUNNER_VARIABLE, &strings(&["run", "dev"])),
            Some((None, strings(&["run", "dev"])))
        );
    }

    #[test]
    fn reads_windows_paths_to_bun() {
        assert_eq!(
            bun_command("bun.exe", &strings(&["test"])),
            Some((None, strings(&["test"])))
        );

        assert_eq!(
            bun_command(r"C:\Users\me\.bun\bin\bun.exe", &strings(&["run", "dev"])),
            Some((
                Some(r"C:\Users\me\.bun\bin\bun.exe".to_string()),
                strings(&["run", "dev"])
            ))
        );

        assert_eq!(
            bun_command(r"C:\tools\Bun.EXE test", &[]),
            Some((Some(r"C:\tools\Bun.EXE".to_string()), strings(&["test"])))
        );
    }

    #[test]
    fn declines_other_programs() {
        assert_eq!(bun_command("npm", &strings(&["test"])), None);
        assert_eq!(bun_command("bunx", &strings(&["vite"])), None);
    }
}
