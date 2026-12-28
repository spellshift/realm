use prost_types::Timestamp;
use std::collections::HashMap;
use std::fmt;
use std::panic::{self, AssertUnwindSafe};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime};
use tokio::sync::mpsc;

use eldritch::agent::agent::Agent;
use eldritch::assets::std::EmptyAssets;
use eldritch::{Interpreter, Printer, Span, Value, format_tprint, pretty_format};
use eldritch_agent::Context;
use pb::c2::{
    ReportOutputRequest, ReportShellTaskOutputMessage, ShellTask, ShellTaskContext,
    ShellTaskOutput, TaskError, report_output_request,
};
use pb::portal::{self, Mote, ShellPayload};

use crate::agent::ImixAgent;

const INTERPRETER_INACTIVITY_TIMEOUT: Duration = Duration::from_secs(3600);
const INTERPRETER_INACTIVITY_POLLING_INTERVAL: Duration = Duration::from_secs(60);

pub enum ShellManagerMessage {
    ProcessTask(ShellTask),
    ProcessPortalPayload(Mote, mpsc::Sender<Mote>),
}

#[derive(Clone)]
pub enum ExecutionContext {
    ShellTask {
        context: ShellTaskContext,
        started_at: Timestamp,
        emitted: Arc<AtomicBool>,
    },
    Portal {
        tx: mpsc::Sender<Mote>,
        stream_id: String,
        seq_id: u64,
        emitted: Arc<AtomicBool>,
    },
    None,
}

fn dispatch_output(
    agent: &Arc<ImixAgent>,
    shell_id: i64,
    context: &ExecutionContext,
    output: String,
    is_error: bool,
) {
    match context {
        ExecutionContext::ShellTask {
            context: stc,
            started_at,
            emitted,
        } => {
            emitted.store(true, Ordering::SeqCst);
            let task_error = if is_error {
                Some(TaskError {
                    msg: output.clone(),
                })
            } else {
                None
            };

            let output_msg = ShellTaskOutput {
                id: stc.shell_task_id,
                output: if is_error { String::new() } else { output },
                error: task_error,
                exec_started_at: Some(started_at.clone()),
                exec_finished_at: Some(Timestamp::from(SystemTime::now())),
            };

            let req = ReportOutputRequest {
                message: Some(report_output_request::Message::ShellTaskOutput(
                    ReportShellTaskOutputMessage {
                        context: Some(stc.clone()),
                        output: Some(output_msg),
                    },
                )),
            };

            if let Err(_e) = agent.report_output(req) {
                #[cfg(feature = "print_debug")]
                log::error!(
                    "Failed to report shell task output {}: {}",
                    stc.shell_task_id,
                    _e
                );
            }
        }
        ExecutionContext::Portal {
            tx,
            stream_id,
            seq_id,
            emitted,
        } => {
            emitted.store(true, Ordering::SeqCst);
            let payload = ShellPayload {
                shell_id,
                input: String::new(),
                output: if is_error {
                    String::new()
                } else {
                    output.clone()
                },
                error: if is_error { output } else { String::new() },
            };
            let mote = Mote {
                stream_id: stream_id.clone(),
                seq_id: *seq_id,
                payload: Some(portal::mote::Payload::Shell(payload)),
            };
            let tx = tx.clone();
            tokio::spawn(async move {
                if let Err(_e) = tx.send(mote).await {
                    #[cfg(feature = "print_debug")]
                    log::error!("Failed to send shell output to portal: {}", _e);
                }
            });
        }
        ExecutionContext::None => {}
    }
}

struct ShellPrinter {
    agent: Arc<ImixAgent>,
    shell_id: i64,
    context: Arc<Mutex<ExecutionContext>>,
}

impl fmt::Debug for ShellPrinter {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ShellPrinter")
            .field("shell_id", &self.shell_id)
            .finish()
    }
}

impl Printer for ShellPrinter {
    fn print_out(&self, _span: &Span, s: &str) {
        let ctx = self.context.lock().unwrap().clone();
        dispatch_output(&self.agent, self.shell_id, &ctx, format!("{}\n", s), false);
    }

    fn print_err(&self, _span: &Span, s: &str) {
        let ctx = self.context.lock().unwrap().clone();
        dispatch_output(&self.agent, self.shell_id, &ctx, s.to_string(), true);
    }
}

pub enum InterpreterCommand {
    ExecuteTask {
        task_id: i64,
        jwt: String,
        input: String,
    },
    ExecutePortal {
        input: String,
        stream_id: String,
        seq_id: u64,
        reply_tx: mpsc::Sender<Mote>,
    },
    Shutdown,
}

struct InterpreterHandle {
    tx: mpsc::Sender<InterpreterCommand>,
    last_activity: Instant,
}

pub struct ShellManager {
    agent: Arc<ImixAgent>,
    interpreters: HashMap<i64, InterpreterHandle>,
    rx: mpsc::Receiver<ShellManagerMessage>,
}

impl ShellManager {
    pub fn new(agent: Arc<ImixAgent>, rx: mpsc::Receiver<ShellManagerMessage>) -> Self {
        Self {
            agent,
            interpreters: HashMap::new(),
            rx,
        }
    }

    pub async fn run(mut self) {
        let mut cleanup_timer = tokio::time::interval(INTERPRETER_INACTIVITY_POLLING_INTERVAL);

        loop {
            tokio::select! {
                msg = self.rx.recv() => {
                    match msg {
                        Some(ShellManagerMessage::ProcessTask(task)) => self.handle_task(task).await,
                        Some(ShellManagerMessage::ProcessPortalPayload(mote, reply_tx)) => self.handle_portal_payload(mote, reply_tx).await,
                        None => break,
                    }
                }
                _ = cleanup_timer.tick() => self.cleanup_inactive_interpreters().await,
            }
        }
    }

    async fn handle_task(&mut self, task: ShellTask) {
        self.ensure_interpreter(task.shell_id);
        if let Some(handle) = self.interpreters.get_mut(&task.shell_id) {
            handle.last_activity = Instant::now();
            let _ = handle
                .tx
                .send(InterpreterCommand::ExecuteTask {
                    task_id: task.id,
                    jwt: task.jwt,
                    input: task.input,
                })
                .await;
        }
    }

    async fn handle_portal_payload(&mut self, mote: Mote, reply_tx: mpsc::Sender<Mote>) {
        if let Some(portal::mote::Payload::Shell(shell_payload)) = mote.payload {
            let shell_id = shell_payload.shell_id;
            self.ensure_interpreter(shell_id);
            if let Some(handle) = self.interpreters.get_mut(&shell_id) {
                handle.last_activity = Instant::now();
                let _ = handle
                    .tx
                    .send(InterpreterCommand::ExecutePortal {
                        input: shell_payload.input,
                        stream_id: mote.stream_id,
                        seq_id: mote.seq_id,
                        reply_tx,
                    })
                    .await;
            }
        }
    }

    fn ensure_interpreter(&mut self, shell_id: i64) {
        if !self.interpreters.contains_key(&shell_id) {
            let (tx, rx) = mpsc::channel(32);
            let agent = self.agent.clone();
            tokio::task::spawn_blocking(move || {
                Self::run_interpreter_loop(agent, shell_id, rx);
            });
            self.interpreters.insert(
                shell_id,
                InterpreterHandle {
                    tx,
                    last_activity: Instant::now(),
                },
            );
        }
    }

    fn run_interpreter_loop(
        agent: Arc<ImixAgent>,
        shell_id: i64,
        mut rx: mpsc::Receiver<InterpreterCommand>,
    ) {
        let context = Arc::new(Mutex::new(ExecutionContext::None));
        let printer = Arc::new(ShellPrinter {
            agent: agent.clone(),
            shell_id,
            context: context.clone(),
        });

        let shell_task_context = ShellTaskContext {
            shell_task_id: 0,
            jwt: String::new(),
        };
        let backend = Arc::new(EmptyAssets {});

        let mut interpreter = Interpreter::new_with_printer(printer)
            .with_default_libs()
            .with_context(
                agent.clone() as std::sync::Arc<dyn eldritch_agent::Agent>,
                Context::ShellTask(shell_task_context),
                Vec::new(),
                backend,
            );

        while let Some(cmd) = rx.blocking_recv() {
            match cmd {
                InterpreterCommand::ExecuteTask {
                    task_id,
                    jwt,
                    input,
                } => {
                    let stc = ShellTaskContext {
                        shell_task_id: task_id,
                        jwt,
                    };
                    *context.lock().unwrap() = ExecutionContext::ShellTask {
                        context: stc.clone(),
                        started_at: Timestamp::from(SystemTime::now()),
                        emitted: Arc::new(AtomicBool::new(false)),
                    };

                    let ctx = Context::ShellTask(stc);
                    let backend = Arc::new(EmptyAssets {});
                    interpreter = interpreter.with_context(agent.clone(), ctx, Vec::new(), backend);

                    Self::execute_interpret(&mut interpreter, &input, &agent, &context, shell_id);
                    *context.lock().unwrap() = ExecutionContext::None;
                }
                InterpreterCommand::ExecutePortal {
                    input,
                    stream_id,
                    seq_id,
                    reply_tx,
                } => {
                    *context.lock().unwrap() = ExecutionContext::Portal {
                        tx: reply_tx,
                        stream_id,
                        seq_id,
                        emitted: Arc::new(AtomicBool::new(false)),
                    };

                    Self::execute_interpret(&mut interpreter, &input, &agent, &context, shell_id);
                    *context.lock().unwrap() = ExecutionContext::None;
                }
                InterpreterCommand::Shutdown => break,
            }
        }
    }

    fn execute_interpret(
        interpreter: &mut Interpreter,
        input: &str,
        agent: &Arc<ImixAgent>,
        context: &Arc<Mutex<ExecutionContext>>,
        shell_id: i64,
    ) {
        let result = panic::catch_unwind(AssertUnwindSafe(|| interpreter.interpret(input)));

        match result {
            Ok(Ok(value)) => {
                let ctx = context.lock().unwrap().clone();
                if !matches!(value, Value::None) {
                    let formatted = format_value_smart(&value);
                    dispatch_output(agent, shell_id, &ctx, formatted, false);
                } else {
                    let emitted = match &ctx {
                        ExecutionContext::ShellTask { emitted, .. } => {
                            emitted.load(Ordering::SeqCst)
                        }
                        ExecutionContext::Portal { emitted, .. } => emitted.load(Ordering::SeqCst),
                        ExecutionContext::None => true,
                    };
                    if !emitted {
                        dispatch_output(agent, shell_id, &ctx, String::new(), false);
                    }
                }
            }
            Ok(Err(e)) => {
                let ctx = context.lock().unwrap().clone();
                dispatch_output(agent, shell_id, &ctx, e, true);
            }
            Err(e) => {
                let msg = if let Some(s) = e.downcast_ref::<&str>() {
                    format!(
                        "Critical Error: Panic occurred during shell execution: {}",
                        s
                    )
                } else if let Some(s) = e.downcast_ref::<String>() {
                    format!(
                        "Critical Error: Panic occurred during shell execution: {}",
                        s
                    )
                } else {
                    "Critical Error: Panic occurred during shell execution".to_string()
                };
                let ctx = context.lock().unwrap().clone();
                dispatch_output(agent, shell_id, &ctx, msg, true);
            }
        }
    }

    async fn cleanup_inactive_interpreters(&mut self) {
        let now = Instant::now();
        let timeout = INTERPRETER_INACTIVITY_TIMEOUT;
        let mut to_remove = Vec::new();

        for (id, handle) in self.interpreters.iter() {
            if now.duration_since(handle.last_activity) >= timeout {
                to_remove.push(*id);
            }
        }

        for id in to_remove {
            if let Some(handle) = self.interpreters.remove(&id) {
                let _ = handle.tx.send(InterpreterCommand::Shutdown).await;
            }
        }
    }
}

/// Formats a Value for REPL output using smart formatting:
/// - Strings are printed directly (interpreting escape sequences)
/// - Dictionaries are pretty-printed (pprint style)
/// - Lists of dictionaries are table-printed (tprint style)
/// - Everything else uses the default Debug format
fn format_value_smart(value: &Value) -> String {
    match value {
        Value::String(s) => format!("{}\n", s),
        Value::Dictionary(_) => {
            let mut buf = String::new();
            pretty_format(value, 0, 2, &mut buf);
            buf.push('\n');
            buf
        }
        Value::List(l) => {
            let items = l.read();
            let is_list_of_dicts =
                !items.is_empty() && items.iter().all(|v| matches!(v, Value::Dictionary(_)));
            drop(items);
            if is_list_of_dicts {
                match format_tprint(value) {
                    Ok(Some(table)) => table,
                    Ok(None) => format!("{:?}\n", value),
                    Err(_) => format!("{:?}\n", value),
                }
            } else {
                let mut buf = String::new();
                pretty_format(value, 0, 2, &mut buf);
                buf.push('\n');
                buf
            }
        }
        _ => format!("{:?}\n", value),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::task::TaskRegistry;
    use pb::c2::{ReportOutputResponse, ShellTask};
    use pb::config::Config;
    use transport::{MockTransport, Transport};

    #[tokio::test]
    async fn test_shell_manager_normal_execution() {
        let (tx, rx) = mpsc::channel(1);
        let runtime_handle = tokio::runtime::Handle::current();

        let config = Config::default();
        let mut transport = MockTransport::default();
        transport.expect_is_active().returning(|| true);
        transport.expect_clone_box().returning(|| {
            let mut t = MockTransport::default();
            t.expect_is_active().returning(|| true);
            t.expect_report_output()
                .withf(|req| {
                    if let Some(report_output_request::Message::ShellTaskOutput(m)) = &req.message
                        && let Some(out) = &m.output
                    {
                        return out.output.contains("2");
                    }
                    false
                })
                .times(1)
                .returning(|_| Ok(ReportOutputResponse::default()));
            Box::new(t)
        });

        let task_registry = Arc::new(TaskRegistry::new());

        let (shell_tx, _shell_rx) = mpsc::channel(1);
        let agent = Arc::new(ImixAgent::new(
            config,
            runtime_handle,
            task_registry,
            shell_tx,
        ));
        agent.update_transport(transport.clone_box()).await;

        let manager = ShellManager::new(agent.clone(), rx);

        let task = ShellTask {
            id: 1,
            shell_id: 1,
            input: "1+1".to_string(),
            sequence_id: 1,
            stream_id: "stream1".to_string(),
            jwt: "test".to_string(),
        };

        // Send task
        tx.send(ShellManagerMessage::ProcessTask(task))
            .await
            .unwrap();

        // Run manager for a bit
        // We need to give enough time for the message to cross to the other thread, execute, and report back
        tokio::select! {
            _ = manager.run() => {},
            _ = tokio::time::sleep(Duration::from_millis(1000)) => {},
        }

        // Flush outputs to ensure transport mock is called
        agent.flush_outputs().await;
    }
}
