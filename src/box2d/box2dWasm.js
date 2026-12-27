// This code implements the `-sMODULARIZE` settings by taking the generated
// JS program code (INNER_JS_CODE) and wrapping it in a factory function.

// When targeting node and ES6 we use `await import ..` in the generated code
// so the outer function needs to be marked as async.
async function createBox2dModule(moduleArg = {}) {
  var Module = moduleArg;
// include: shell.js
// include: minimum_runtime_check.js
// end include: minimum_runtime_check.js
// The Module object: Our interface to the outside world. We import
// and export values on it. There are various ways Module can be used:
// 1. Not defined. We create it here
// 2. A function parameter, function(moduleArg) => Promise<Module>
// 3. pre-run appended it, var Module = {}; ..generated code..
// 4. External script tag defines var Module.
// We need to check if Module already exists (e.g. case 3 above).
// Substitution will be replaced with actual code on later stage of the build,
// this way Closure Compiler will not mangle it (e.g. case 4. above).
// Note that if you want to run closure, and also to use Module
// after the generated code, you will need to define   var Module = {};
// before the code. Then that object will be used in the code, and you
// can continue to use Module afterwards as well.
// Determine the runtime environment we are in. You can customize this by
// setting the ENVIRONMENT setting at compile time (see settings.js).
// Attempt to auto-detect the environment
var ENVIRONMENT_IS_WEB = !!globalThis.window;

var ENVIRONMENT_IS_WORKER = !!globalThis.WorkerGlobalScope;

// N.b. Electron.js environment is simultaneously a NODE-environment, but
// also a web environment.
var ENVIRONMENT_IS_NODE = globalThis.process?.versions?.node && globalThis.process?.type != "renderer";

// Three configurations we can be running in:
// 1) We could be the application main() thread running in the main JS UI thread. (ENVIRONMENT_IS_WORKER == false and ENVIRONMENT_IS_PTHREAD == false)
// 2) We could be the application main() running directly in a worker. (ENVIRONMENT_IS_WORKER == true, ENVIRONMENT_IS_PTHREAD == false)
// 3) We could be an application pthread running in a worker. (ENVIRONMENT_IS_WORKER == true and ENVIRONMENT_IS_PTHREAD == true)
// The way we signal to a worker that it is hosting a pthread is to construct
// it with a specific name.
var ENVIRONMENT_IS_PTHREAD = ENVIRONMENT_IS_WORKER && globalThis.name == "em-pthread";

// --pre-jses are emitted after the Module integration code, so that they can
// refer to Module (if they choose; they can also define Module)
var programArgs = [];

var thisProgram = "./this.program";

var quit_ = (status, toThrow) => {
  throw toThrow;
};

var _scriptName = import.meta.url;

// `/` should be present at the end if `scriptDirectory` is not empty
var scriptDirectory = "";

function locateFile(path) {
  if (Module["locateFile"]) {
    return Module["locateFile"](path, scriptDirectory);
  }
  return scriptDirectory + path;
}

// Hooks that are implemented differently in different runtime environments.
var readAsync, readBinary;

// Note that this includes Node.js workers when relevant (pthreads is enabled).
// Node.js workers are detected as a combination of ENVIRONMENT_IS_WORKER and
// ENVIRONMENT_IS_NODE.
if (ENVIRONMENT_IS_WEB || ENVIRONMENT_IS_WORKER) {
  try {
    scriptDirectory = new URL(".", _scriptName).href;
  } catch {}
  {
    // include: web_or_worker_shell_read.js
    if (ENVIRONMENT_IS_WORKER) {
      readBinary = url => {
        var xhr = new XMLHttpRequest;
        xhr.open("GET", url, false);
        xhr.responseType = "arraybuffer";
        xhr.send(null);
        return new Uint8Array(/** @type{!ArrayBuffer} */ (xhr.response));
      };
    }
    readAsync = async url => {
      var response = await fetch(url, {
        credentials: "same-origin"
      });
      if (response.ok) {
        return response.arrayBuffer();
      }
      throw new Error(response.status + " : " + response.url);
    };
  }
} else {}

var out = console.log.bind(console);

var err = console.error.bind(console);

// end include: shell.js
// include: preamble.js
// === Preamble library stuff ===
// Documentation for the public APIs defined in this file must be updated in:
//    site/source/docs/api_reference/preamble.js.rst
// A prebuilt local version of the documentation is available at:
//    site/build/text/docs/api_reference/preamble.js.txt
// You can also build docs locally as HTML or other formats in site/
// An online HTML version (which may be of a different version of Emscripten)
//    is up at http://kripken.github.io/emscripten-site/docs/api_reference/preamble.js.html
var wasmBinary;

// Wasm globals
// For sending to workers.
var wasmModule;

//========================================
// Runtime essentials
//========================================
// whether we are quitting the application. no code should run after this.
// set in exit() and abort()
var ABORT = false;

// set by exit() and abort().  Passed to 'onExit' handler.
// NOTE: This is also used as the process return code in shell environments
// but only when noExitRuntime is false.
var EXITSTATUS;

// include: runtime_common.js
// include: runtime_exceptions.js
// Base Emscripten EH error class
class EmscriptenEH {}

class EmscriptenSjLj extends EmscriptenEH {}

// end include: runtime_exceptions.js
// include: runtime_debug.js
// end include: runtime_debug.js
// Support for growable heap + pthreads, where the buffer may change, so JS views
// must be updated.
function growMemViews() {
  // `updateMemoryViews` updates all the views simultaneously, so it's enough to check any of them.
  if (wasmMemory.buffer != HEAP8.buffer) {
    updateMemoryViews();
  }
}

// include: runtime_pthread.js
// Pthread Web Worker handling code.
// This code runs only on pthread web workers and handles pthread setup
// and communication with the main thread via postMessage.
var startWorker;

if (ENVIRONMENT_IS_PTHREAD) {
  // Thread-local guard variable for one-time init of the JS state
  var initializedJS = false;
  // Turn unhandled rejected promises into errors so that the main thread will be
  // notified about them.
  self.onunhandledrejection = e => {
    throw e.reason || e;
  };
  function handleMessage(e) {
    try {
      var msgData = e.data;
      //dbg('msgData: ' + Object.keys(msgData));
      var cmd = msgData.cmd;
      if (cmd == 1) {
        // Preload command that is called once per worker to parse and load the Emscripten code.
        // Until we initialize the runtime, queue up any further incoming messages.
        let messageQueue = [];
        self.onmessage = e => messageQueue.push(e);
        // And add a callback for when the runtime is initialized.
        startWorker = () => {
          // Notify the main thread that this thread has loaded.
          postMessage({
            cmd: 3
          });
          // Process any messages that were queued before the thread was ready.
          for (let msg of messageQueue) {
            handleMessage(msg);
          }
          // Restore the real message handler.
          self.onmessage = handleMessage;
        };
        // Use `const` here to ensure that the variable is scoped only to
        // that iteration, allowing safe reference from a closure.
        for (const handler of msgData.handlers) {
          // If the main module has a handler for a certain event, but no
          // handler exists on the pthread worker, then proxy that handler
          // back to the main thread.
          if (!Module[handler] || Module[handler].proxy) {
            Module[handler] = (...args) => {
              postMessage({
                cmd: 9,
                handler,
                args
              });
            };
            // Rebind the out / err handlers if needed
            if (handler == "print") out = Module[handler];
            if (handler == "printErr") err = Module[handler];
          }
        }
        wasmMemory = msgData.wasmMemory;
        updateMemoryViews();
        wasmModule = msgData.wasmModule;
        createWasm();
        run();
        startWorker();
      } else if (cmd == 2) {
        // Call inside JS module to set up the stack frame for this pthread in JS module scope.
        // This needs to be the first thing that we do, as we cannot call to any C/C++ functions
        // until the thread stack is initialized.
        establishStackSpace(msgData.pthread_ptr);
        // Pass the thread address to wasm to store it for fast access.
        __emscripten_thread_init(msgData.pthread_ptr, /*is_main=*/ 0, /*is_runtime=*/ 0, /*can_block=*/ 1, 0, 0);
        PThread.threadInitTLS();
        // Await mailbox notifications with `Atomics.waitAsync` so we can start
        // using the fast `Atomics.notify` notification path.
        __emscripten_thread_mailbox_await(msgData.pthread_ptr);
        if (!initializedJS) {
          initializedJS = true;
        }
        try {
          invokeEntryPoint(msgData.start_routine, msgData.arg);
        } catch (ex) {
          if (ex != "unwind") {
            // The pthread "crashed".  Do not call `_emscripten_thread_exit` (which
            // would make this thread joinable).  Instead, re-throw the exception
            // and let the top level handler propagate it back to the main thread.
            throw ex;
          }
        }
      } else if (cmd == 4) {
        if (initializedJS) {
          checkMailbox();
        }
      } else if (cmd) {
        // The received message looks like something that should be handled by this message
        // handler, (since there is a cmd field present), but is not one of the
        // recognized commands:
        err(`worker: received unknown command ${cmd}`);
        err(msgData);
      }
    } catch (ex) {
      if (runtimeInitialized) __emscripten_thread_crashed();
      throw ex;
    }
  }
  self.onmessage = handleMessage;
}

// ENVIRONMENT_IS_PTHREAD
// end include: runtime_pthread.js
// Memory management
var runtimeInitialized = false;

// When ALLOW_MEMORY_GROWTH is enabled, the conversion from Wasm
// memory to ArrayBuffer requires some additional logic.
function getMemoryBuffer() {
  return wasmMemory.buffer;
}

function updateMemoryViews() {
  // If we already have a heap that is resizeable/growable buffer we don't
  // need to do anything in updateMemoryViews.
  if (HEAP8?.buffer?.growable) return;
  var b = getMemoryBuffer();
  HEAP8 = new Int8Array(b);
  HEAPU8 = new Uint8Array(b);
  Module["HEAP32"] = HEAP32 = new Int32Array(b);
  HEAPU32 = new Uint32Array(b);
  Module["HEAPF32"] = HEAPF32 = new Float32Array(b);
  HEAPF64 = new Float64Array(b);
  HEAP64 = new BigInt64Array(b);
}

// In non-standalone/normal mode, we create the memory here.
// include: runtime_init_memory.js
// Create the wasm memory. (Note: this only applies if IMPORTED_MEMORY is defined)
// check for full engine support (use string 'subarray' to avoid closure compiler confusion)
function initMemory() {
  if ((ENVIRONMENT_IS_PTHREAD)) {
    return;
  }
  if (Module["wasmMemory"]) {
    wasmMemory = Module["wasmMemory"];
  } else {
    var INITIAL_MEMORY = Module["INITIAL_MEMORY"] || 16777216;
    /** @suppress {checkTypes} */ wasmMemory = new WebAssembly.Memory({
      "initial": INITIAL_MEMORY / 65536,
      // In theory we should not need to emit the maximum if we want "unlimited"
      // or 4GB of memory, but VMs error on that atm, see
      // https://github.com/emscripten-core/emscripten/issues/14130
      // And in the pthreads case we definitely need to emit a maximum. So
      // always emit one.
      "maximum": 32768,
      "shared": true
    });
  }
  updateMemoryViews();
}

// end include: runtime_init_memory.js
// include: memoryprofiler.js
// end include: memoryprofiler.js
// end include: runtime_common.js
function preRun() {
  var preRun = Module["preRun"];
  if (preRun) {
    if (typeof preRun == "function") preRun = [ preRun ];
    onPreRuns.push(...preRun);
  }
  // Begin ATPRERUNS hooks
  callRuntimeCallbacks(onPreRuns);
}

function initRuntime() {
  runtimeInitialized = true;
  if (ENVIRONMENT_IS_PTHREAD) return;
  // No ATINITS hooks
  wasmExports["s"]();
}

function postRun() {
  var postRun = Module["postRun"];
  if (postRun) {
    if (typeof postRun == "function") postRun = [ postRun ];
    onPostRuns.push(...postRun);
  }
  // Begin ATPOSTRUNS hooks
  callRuntimeCallbacks(onPostRuns);
}

/**
 * @param {string|number=} what
 */ function abort(what) {
  Module["onAbort"]?.(what);
  what = `Aborted(${what})`;
  // TODO(sbc): Should we remove printing and leave it up to whoever
  // catches the exception?
  err(what);
  ABORT = true;
  what += ". Build with -sASSERTIONS for more info.";
  // Use a wasm runtime error, because a JS error might be seen as a foreign
  // exception, which means we'd run destructors on it. We need the error to
  // simply make the program stop.
  // FIXME This approach does not work in Wasm EH because it currently does not assume
  // all RuntimeErrors are from traps; it decides whether a RuntimeError is from
  // a trap or not based on a hidden field within the object. So at the moment
  // we don't have a way of throwing a wasm trap from JS. TODO Make a JS API that
  // allows this in the wasm spec.
  // Suppress closure compiler warning here. Closure compiler's builtin extern
  // definition for WebAssembly.RuntimeError claims it takes no arguments even
  // though it can.
  // TODO(https://github.com/google/closure-compiler/pull/3913): Remove if/when upstream closure gets fixed.
  /** @suppress {checkTypes} */ var e = new WebAssembly.RuntimeError(what);
  // Throw the error whether or not MODULARIZE is set because abort is used
  // in code paths apart from instantiation where an exception is expected
  // to be thrown when abort is called.
  throw e;
}

var wasmBinaryFile;

function findWasmBinary() {
  if (Module["locateFile"]) {
    return locateFile("box2dWasm.wasm");
  }
  // Use bundler-friendly `new URL(..., import.meta.url)` pattern; works in browsers too.
  return new URL("box2dWasm.wasm", import.meta.url).href;
}

function getBinarySync(file) {
  if (readBinary) {
    return readBinary(file);
  }
  // Throwing a plain string here, even though it not normally advisable since
  // this gets turning into an `abort` in instantiateArrayBuffer.
  throw "both async and sync fetching of the wasm failed";
}

async function getWasmBinary(binaryFile) {
  // If we don't have the binary yet, load it asynchronously using readAsync.
  if (!wasmBinary) {
    // Fetch the binary using readAsync
    try {
      var response = await readAsync(binaryFile);
      return new Uint8Array(response);
    } catch {}
  }
  // Otherwise, getBinarySync should be able to get it synchronously
  return getBinarySync(binaryFile);
}

async function instantiateArrayBuffer(binaryFile, imports) {
  try {
    var binary = await getWasmBinary(binaryFile);
    var instance = await WebAssembly.instantiate(binary, imports);
    return instance;
  } catch (reason) {
    err(`failed to asynchronously prepare wasm: ${reason}`);
    abort(reason);
  }
}

async function instantiateAsync(binary, binaryFile, imports) {
  if (!binary) {
    try {
      var response = fetch(binaryFile, {
        credentials: "same-origin"
      });
      var instantiationResult = await WebAssembly.instantiateStreaming(response, imports);
      return instantiationResult;
    } catch (reason) {
      // We expect the most common failure cause to be a bad MIME type for the binary,
      // in which case falling back to ArrayBuffer instantiation should work.
      err(`wasm streaming compile failed: ${reason}`);
      err("falling back to ArrayBuffer instantiation");
    }
  }
  return instantiateArrayBuffer(binaryFile, imports);
}

function getWasmImports() {
  assignWasmImports();
  // prepare imports
  var imports = {
    "a": wasmImports
  };
  return imports;
}

// Create the wasm instance.
// Receives the wasm imports, returns the exports.
async function createWasm() {
  // Load the wasm module and create an instance of using native support in the JS engine.
  // handle a generated wasm instance, receiving its exports and
  // performing other necessary setup
  function receiveInstance(instance, module) {
    wasmExports = instance.exports;
    registerTLSInit(wasmExports["Ed"]);
    assignWasmExports(wasmExports);
    // We now have the Wasm module loaded up, keep a reference to the compiled module so we can post it to the workers.
    wasmModule = module;
    return wasmExports;
  }
  // Prefer streaming instantiation if available.
  function receiveInstantiationResult(result) {
    // 'result' is a ResultObject object which has both the module and instance.
    // receiveInstance() will swap in the exports (to Module.asm) so they can be called
    return receiveInstance(result["instance"], result["module"]);
  }
  var info = getWasmImports();
  // User shell pages can write their own Module.instantiateWasm = function(imports, successCallback) callback
  // to manually instantiate the Wasm module themselves. This allows pages to
  // run the instantiation parallel to any other async startup actions they are
  // performing.
  // Also pthreads and wasm workers initialize the wasm instance through this
  // path.
  var instantiateWasm = Module["instantiateWasm"];
  if (instantiateWasm) {
    return new Promise(resolve => {
      instantiateWasm(info, (inst, mod) => resolve(receiveInstance(inst, mod)));
    });
  }
  if ((ENVIRONMENT_IS_PTHREAD)) {
    // Instantiate from the module that was received via postMessage from
    // the main thread. We can just use sync instantiation in the worker.
    var instance = new WebAssembly.Instance(wasmModule, getWasmImports());
    return receiveInstance(instance, wasmModule);
  }
  wasmBinaryFile ??= findWasmBinary();
  var result = await instantiateAsync(wasmBinary, wasmBinaryFile, info);
  var exports = receiveInstantiationResult(result);
  return exports;
}

// end include: preamble.js
// Begin JS library code
class ExitStatus {
  name="ExitStatus";
  constructor(status) {
    this.message = `Program terminated with exit(${status})`;
    this.status = status;
  }
}

/** @type {!Int8Array} */ var HEAP8;

var terminateWorker = worker => {
  worker.terminate();
  // terminate() can be asynchronous, so in theory the worker can continue
  // to run for some amount of time after termination.  However from our POV
  // the worker is now dead and we don't want to hear from it again, so we stub
  // out its message handler here.  This avoids having to check in each of
  // the onmessage handlers if the message was coming from a valid worker.
  worker.onmessage = e => {};
};

var cleanupThread = pthread_ptr => {
  var worker = PThread.pthreads[pthread_ptr];
  PThread.returnWorkerToPool(worker);
};

var callRuntimeCallbacks = callbacks => {
  while (callbacks.length > 0) {
    // Pass the module as the first argument.
    callbacks.shift()(Module);
  }
};

var onPreRuns = [];

var spawnThread = threadParams => {
  var worker = PThread.getNewWorker();
  if (!worker) {
    // No available workers in the PThread pool.
    return 6;
  }
  // Add to pthreads map
  PThread.pthreads[threadParams.pthread_ptr] = worker;
  worker.pthread_ptr = threadParams.pthread_ptr;
  var msg = {
    cmd: 2,
    start_routine: threadParams.startRoutine,
    arg: threadParams.arg,
    pthread_ptr: threadParams.pthread_ptr
  };
  // Ask the worker to start executing its pthread entry point function.
  worker.postMessage(msg, threadParams.transferList);
  return 0;
};

var runtimeKeepaliveCounter = 0;

var keepRuntimeAlive = () => noExitRuntime || runtimeKeepaliveCounter > 0;

var stackSave = () => _emscripten_stack_get_current();

var stackRestore = val => __emscripten_stack_restore(val);

var stackAlloc = sz => __emscripten_stack_alloc(sz);

/** @type {!Float64Array} */ var HEAPF64;

/** not-@type {!BigInt64Array} */ var HEAP64;

/** @type{function(number, (number|boolean), ...number)} */ var proxyToMainThread = (funcIndex, emAsmAddr, proxyMode, ...callArgs) => {
  // EM_ASM proxying is done by passing a pointer to the address of the EM_ASM
  // content as `emAsmAddr`.  JS library proxying is done by passing an index
  // into `proxiedJSCallArgs` as `funcIndex`. If `emAsmAddr` is non-zero then
  // `funcIndex` will be ignored.
  // Additional arguments are passed after the first three are the actual
  // function arguments.
  // The serialization buffer contains the number of call params, and then
  // all the args here.
  // We also pass 'proxyMode' to C separately, since C needs to look at it.
  // Allocate a buffer (on the stack), which will be copied if necessary by
  // the C code.
  // First passed parameter specifies the number of arguments to the function.
  // When BigInt support is enabled, we must handle types in a more complex
  // way, detecting at runtime if a value is a BigInt or not (as we have no
  // type info here). To do that, add a "prefix" before each value that
  // indicates if it is a BigInt, which effectively doubles the number of
  // values we serialize for proxying. TODO: pack this?
  var bufSize = 8 * callArgs.length * 2;
  var sp = stackSave();
  var args = stackAlloc(bufSize);
  var b = ((args) >> 3);
  for (var arg of callArgs) {
    if (typeof arg == "bigint") {
      // The prefix is non-zero to indicate a bigint.
      (growMemViews(), HEAP64)[b++] = 1n;
      (growMemViews(), HEAP64)[b++] = arg;
    } else {
      // The prefix is zero to indicate a JS Number.
      (growMemViews(), HEAP64)[b++] = 0n;
      (growMemViews(), HEAPF64)[b++] = arg;
    }
  }
  var rtn = __emscripten_run_js_on_main_thread(funcIndex, emAsmAddr, bufSize, args, proxyMode);
  stackRestore(sp);
  return rtn;
};

function _proc_exit(code) {
  if (ENVIRONMENT_IS_PTHREAD) return proxyToMainThread(0, 0, 1, code);
  EXITSTATUS = code;
  if (!keepRuntimeAlive()) {
    PThread.terminateAllThreads();
    Module["onExit"]?.(code);
    ABORT = true;
  }
  quit_(code, new ExitStatus(code));
}

function exitOnMainThread(returnCode) {
  if (ENVIRONMENT_IS_PTHREAD) return proxyToMainThread(1, 0, 0, returnCode);
  _exit(returnCode);
}

/** @param {boolean|number=} implicit */ var exitJS = (status, implicit) => {
  EXITSTATUS = status;
  if (ENVIRONMENT_IS_PTHREAD) {
    // implicit exit can never happen on a pthread
    // When running in a pthread we propagate the exit back to the main thread
    // where it can decide if the whole process should be shut down or not.
    // The pthread may have decided not to exit its own runtime, for example
    // because it runs a main loop, but that doesn't affect the main thread.
    exitOnMainThread(status);
    throw "unwind";
  }
  _proc_exit(status);
};

var _exit = exitJS;

var waitAsyncPolyfilled = (!Atomics.waitAsync || (globalThis.navigator?.userAgent && Number((navigator.userAgent.match(/Chrom(e|ium)\/([0-9]+)\./) || [])[2]) < 91));

/** @type {!Int32Array} */ var HEAP32;

var PThread = {
  unusedWorkers: [],
  tlsInitFunctions: [],
  pthreads: {},
  init() {
    if ((!(ENVIRONMENT_IS_PTHREAD))) {
      PThread.initMainThread();
    }
  },
  initMainThread() {},
  terminateAllThreads: () => {
    // Attempt to kill all workers.  Sadly (at least on the web) there is no
    // way to terminate a worker synchronously, or to be notified when a
    // worker is actually terminated.  This means there is some risk that
    // pthreads will continue to be executing after `worker.terminate` has
    // returned.  For this reason, we don't call `returnWorkerToPool` here or
    // free the underlying pthread data structures.
    for (var worker of Object.values(PThread.pthreads)) {
      terminateWorker(worker);
    }
    for (var worker of PThread.unusedWorkers) {
      terminateWorker(worker);
    }
    PThread.unusedWorkers = [];
    PThread.pthreads = {};
  },
  terminateRuntime: () => {
    PThread.terminateAllThreads();
    var pthread_ptr = _pthread_self();
    ___set_thread_state(0, 0, 0, 1);
    if (!waitAsyncPolyfilled) {
      // Break the waitAsync loop.  Note that checkMailbox will not
      // re-register since the `___set_thread_state` above causes _pthread_self
      // to return 0.
      Atomics.notify((growMemViews(), HEAP32), ((pthread_ptr) >> 2));
    }
  },
  returnWorkerToPool: worker => {
    // We don't want to run main thread queued calls here, since we are doing
    // some operations that leave the worker queue in an invalid state until
    // we are completely done (it would be bad if free() ends up calling a
    // queued pthread_create which looks at the global data structures we are
    // modifying). To achieve that, defer the free() until the very end, when
    // we are all done.
    var pthread_ptr = worker.pthread_ptr;
    delete PThread.pthreads[pthread_ptr];
    // Note: worker is intentionally not terminated so the pool can
    // dynamically grow.
    PThread.unusedWorkers.push(worker);
    // Not a running Worker anymore
    // Detach the worker from the pthread object, and return it to the
    // worker pool as an unused worker.
    worker.pthread_ptr = 0;
    // Finally, free the underlying (and now-unused) pthread structure in
    // linear memory.
    __emscripten_thread_free_data(pthread_ptr);
  },
  threadInitTLS() {
    // Call thread init functions (these are the _emscripten_tls_init for each
    // module loaded.
    PThread.tlsInitFunctions.forEach(f => f());
  },
  loadWasmModuleToWorker: worker => new Promise(onFinishedLoading => {
    worker.onmessage = e => {
      var d = e.data;
      var cmd = d.cmd;
      // If this message is intended to a recipient that is not the main
      // thread, forward it to the target thread. This is currently only
      // used by `CMD_CHECK_MAILBOX`.
      if (d.targetThread && d.targetThread != _pthread_self()) {
        var targetWorker = PThread.pthreads[d.targetThread];
        targetWorker?.postMessage(d);
        return;
      }
      if (d === "setimmediate" || d === "_si") {
        // Worker wants to postMessage() to itself to implement setImmediate()
        // emulation.
        worker.postMessage(d);
        return;
      }
      switch (cmd) {
       case 4:
        checkMailbox();
        break;

       case 5:
        spawnThread(d);
        break;

       case 6:
        // cleanupThread needs to be run via callUserCallback since it calls
        // back into user code to free thread data. Without this it's possible
        // the unwind or ExitStatus exception could escape here.
        callUserCallback(() => cleanupThread(d.thread));
        break;

       case 3:
        onFinishedLoading(worker);
        break;

       case 9:
        Module[d.handler](...d.args);
        break;

       default:
        // The received message looks like something that should be handled by this message
        // handler, (since there is a e.data.cmd field present), but is not one of the
        // recognized commands:
        if (cmd) err(`worker sent an unknown command ${cmd}`);
      }
    };
    worker.onerror = e => {
      var message = "worker sent an error!";
      err(`${message} ${e.filename}:${e.lineno}: ${e.message}`);
      throw e;
    };
    // When running on a pthread, none of the incoming parameters on the module
    // object are present. Proxy known handlers back to the main thread if specified.
    var handlers = [];
    var knownHandlers = [ "onExit", "onAbort", "print", "printErr" ];
    for (var handler of knownHandlers) {
      if (Module.propertyIsEnumerable(handler)) {
        handlers.push(handler);
      }
    }
    // Ask the new worker to load up the Emscripten-compiled page. This is a heavy operation.
    worker.postMessage({
      cmd: 1,
      handlers,
      wasmMemory,
      wasmModule
    });
  }),
  allocateUnusedWorker() {
    var worker;
    // If we're using module output, use bundler-friendly pattern.
    // We need to generate the URL with import.meta.url as the base URL of the JS file
    // instead of just using new URL(import.meta.url) because bundlers only recognize
    // the first case in their bundling step. The latter ends up producing an invalid
    // URL to import from the server (e.g., for webpack the file:// path).
    // See https://github.com/webpack/webpack/issues/12638
    worker = new Worker(new URL("box2dWasm.js", import.meta.url), {
      "type": "module",
      // This is the way that we signal to the Web Worker that it is hosting
      // a pthread.
      "name": "em-pthread"
    });
    PThread.unusedWorkers.push(worker);
    return worker;
  },
  getNewWorker() {
    if (PThread.unusedWorkers.length == 0) {
      // PTHREAD_POOL_SIZE_STRICT should show a warning and, if set to level `2`, return from the function.
      var newWorker = PThread.allocateUnusedWorker();
      PThread.loadWasmModuleToWorker(newWorker);
    }
    return PThread.unusedWorkers.pop();
  }
};

var onPostRuns = [];

/** @type {!Uint32Array} */ var HEAPU32;

function establishStackSpace(pthread_ptr) {
  var stackHigh = (growMemViews(), HEAPU32)[(((pthread_ptr) + (48)) >> 2)];
  var stackSize = (growMemViews(), HEAPU32)[(((pthread_ptr) + (52)) >> 2)];
  var stackLow = stackHigh - stackSize;
  // Set stack limits used by `emscripten/stack.h` function.  These limits are
  // cached in wasm-side globals to make checks as fast as possible.
  _emscripten_stack_set_limits(stackHigh, stackLow);
  // Call inside wasm module to set up the stack frame for this pthread in wasm module scope
  stackRestore(stackHigh);
}

var wasmTableMirror = [];

var getWasmTableEntry = funcPtr => {
  var func = wasmTableMirror[funcPtr];
  if (!func) {
    /** @suppress {checkTypes} */ wasmTableMirror[funcPtr] = func = wasmTable.get(funcPtr);
  }
  return func;
};

var invokeEntryPoint = (ptr, arg) => {
  // An old thread on this worker may have been canceled without returning the
  // `runtimeKeepaliveCounter` to zero. Reset it now so the new thread won't
  // be affected.
  runtimeKeepaliveCounter = 0;
  // Same for noExitRuntime.  The default for pthreads should always be false
  // otherwise pthreads would never complete and attempts to pthread_join to
  // them would block forever.
  // pthreads can still choose to set `noExitRuntime` explicitly, or
  // call emscripten_unwind_to_js_event_loop to extend their lifetime beyond
  // their main function.  See comment in src/runtime_pthread.js for more.
  noExitRuntime = 0;
  // pthread entry points are always of signature 'void *ThreadMain(void *arg)'
  // Native codebases sometimes spawn threads with other thread entry point
  // signatures, such as void ThreadMain(void *arg), void *ThreadMain(), or
  // void ThreadMain().  That is not acceptable per C/C++ specification, but
  // x86 compiler ABI extensions enable that to work. If you find the
  // following line to crash, either change the signature to "proper" void
  // *ThreadMain(void *arg) form, or try linking with the Emscripten linker
  // flag -sEMULATE_FUNCTION_POINTER_CASTS to add in emulation for this x86
  // ABI extension.
  var result = getWasmTableEntry(ptr)(arg);
  function finish(result) {
    // In MINIMAL_RUNTIME the noExitRuntime concept does not apply to
    // pthreads. To exit a pthread with live runtime, use the function
    // emscripten_unwind_to_js_event_loop() in the pthread body.
    if (keepRuntimeAlive()) {
      EXITSTATUS = result;
      return;
    }
    __emscripten_thread_exit(result);
  }
  finish(result);
};

var noExitRuntime = true;

var registerTLSInit = tlsInitFunc => PThread.tlsInitFunctions.push(tlsInitFunc);

var wasmMemory;

function pthreadCreateProxied(pthread_ptr, attr, startRoutine, arg) {
  if (ENVIRONMENT_IS_PTHREAD) return proxyToMainThread(2, 0, 1, pthread_ptr, attr, startRoutine, arg);
  return ___pthread_create_js(pthread_ptr, attr, startRoutine, arg);
}

var _emscripten_has_threading_support = () => !!globalThis.SharedArrayBuffer;

var ___pthread_create_js = (pthread_ptr, attr, startRoutine, arg) => {
  if (!_emscripten_has_threading_support()) {
    return 6;
  }
  // List of JS objects that will transfer ownership to the Worker hosting the thread
  var transferList = [];
  var error = 0;
  // Synchronously proxy the thread creation to main thread if possible. If we
  // need to transfer ownership of objects, then proxy asynchronously via
  // postMessage.
  if (ENVIRONMENT_IS_PTHREAD && (transferList.length === 0 || error)) {
    return pthreadCreateProxied(pthread_ptr, attr, startRoutine, arg);
  }
  // If on the main thread, and accessing Canvas/OffscreenCanvas failed, abort
  // with the detected error.
  if (error) return error;
  var threadParams = {
    startRoutine,
    pthread_ptr,
    arg,
    transferList
  };
  if (ENVIRONMENT_IS_PTHREAD) {
    // The prepopulated pool of web workers that can host pthreads is stored
    // in the main JS thread. Therefore if a pthread is attempting to spawn a
    // new thread, the thread creation must be deferred to the main JS thread.
    threadParams.cmd = 5;
    postMessage(threadParams, transferList);
    // When we defer thread creation this way, we have no way to detect thread
    // creation synchronously today, so we have to assume success and return 0.
    return 0;
  }
  // We are the main thread, so we have the pthread warmup pool in this
  // thread and can fire off JS thread creation directly ourselves.
  return spawnThread(threadParams);
};

var __abort_js = () => abort("");

var __emscripten_init_main_thread_js = tb => {
  var can_block = !ENVIRONMENT_IS_WEB;
  // Feature detect whether the main thread can block.
  try {
    Atomics.wait((growMemViews(), HEAP32), 0, 0, 0);
    can_block = true;
  } catch (e) {}
  // Pass the thread address to the native code where they are stored in wasm
  // globals which act as a form of TLS. Global constructors trying
  // to access this value will read the wrong value, but that is UB anyway.
  __emscripten_thread_init(tb, /*is_main=*/ !ENVIRONMENT_IS_WORKER, /*is_runtime=*/ 1, can_block, /*default_stacksize=*/ 65536, /*start_profiling=*/ false);
  PThread.threadInitTLS();
};

var handleException = e => {
  // Certain exception types we do not treat as errors since they are used for
  // internal control flow.
  // 1. ExitStatus, which is thrown by exit()
  // 2. "unwind", which is thrown by emscripten_unwind_to_js_event_loop() and others
  //    that wish to return to JS event loop.
  if (e instanceof ExitStatus || e == "unwind") {
    return EXITSTATUS;
  }
  quit_(1, e);
};

var maybeExit = () => {
  if (!keepRuntimeAlive()) {
    try {
      if (ENVIRONMENT_IS_PTHREAD) {
        // exit the current thread, but only if there is one active.
        // TODO(https://github.com/emscripten-core/emscripten/issues/25076):
        // Unify this check with the runtimeExited check above
        if (_pthread_self()) __emscripten_thread_exit(EXITSTATUS);
        return;
      }
      _exit(EXITSTATUS);
    } catch (e) {
      handleException(e);
    }
  }
};

var callUserCallback = func => {
  if (ABORT) {
    return;
  }
  try {
    return func();
  } catch (e) {
    handleException(e);
  } finally {
    maybeExit();
  }
};

var __emscripten_thread_mailbox_await = pthread_ptr => {
  if (!waitAsyncPolyfilled) {
    // Wait on the pthread's initial self-pointer field because it is easy and
    // safe to access from sending threads that need to notify the waiting
    // thread.
    // Note: Under wasm64 only the low 32-bit of the pthread_ptr are
    // read/compared here, but we don't actually care about the exact values
    // here as long as they match.
    var wait = Atomics.waitAsync((growMemViews(), HEAP32), ((pthread_ptr) >> 2), pthread_ptr);
    wait.value.then(checkMailbox);
    var waitingAsync = pthread_ptr + 112;
    Atomics.store((growMemViews(), HEAP32), ((waitingAsync) >> 2), 1);
  }
};

var checkMailbox = () => {
  // checkMailbox can be called after the pthread has shut down. See
  // Pthread.terminateRuntime().
  // In this case we return silently without re-registering using waitAsync.
  // Perhaps there is a more universal way we can detect runtime has exited.
  // TODO(https://github.com/emscripten-core/emscripten/issues/25076)
  var pthread_ptr = _pthread_self();
  if (!pthread_ptr) return;
  callUserCallback(() => {
    // If we are using Atomics.waitAsync as our notification mechanism, wait
    // for a notification before processing the mailbox to avoid missing any
    // work that could otherwise arrive after we've finished processing the
    // mailbox and before we're ready for the next notification.
    __emscripten_thread_mailbox_await(pthread_ptr);
    __emscripten_check_mailbox();
  });
};

var __emscripten_notify_mailbox_postmessage = (targetThread, currThreadId) => {
  if (targetThread == currThreadId) {
    setTimeout(checkMailbox);
  } else if (ENVIRONMENT_IS_PTHREAD) {
    postMessage({
      targetThread,
      cmd: 4
    });
  } else {
    var worker = PThread.pthreads[targetThread];
    if (!worker) {
      return;
    }
    worker.postMessage({
      cmd: 4
    });
  }
};

var proxiedJSCallArgs = [];

var __emscripten_receive_on_main_thread_js = (funcIndex, emAsmAddr, callingThread, bufSize, args, ctx, ctxArgs) => {
  // Sometimes we need to backproxy events to the calling thread (e.g.
  // HTML5 DOM events handlers such as
  // emscripten_set_mousemove_callback()), so keep track in a globally
  // accessible variable about the thread that initiated the proxying.
  proxiedJSCallArgs.length = 0;
  var b = ((args) >> 3);
  var end = ((args + bufSize) >> 3);
  while (b < end) {
    var arg;
    if ((growMemViews(), HEAP64)[b++]) {
      // It's a BigInt.
      arg = (growMemViews(), HEAP64)[b++];
    } else {
      // It's a Number.
      arg = (growMemViews(), HEAPF64)[b++];
    }
    proxiedJSCallArgs.push(arg);
  }
  // Proxied JS library funcs use funcIndex and EM_ASM functions use emAsmAddr
  var func = proxiedFunctionTable[funcIndex];
  PThread.currentProxiedOperationCallerThread = callingThread;
  var rtn = func(...proxiedJSCallArgs);
  PThread.currentProxiedOperationCallerThread = 0;
  if (ctx) {
    rtn.then(rtn => __emscripten_run_js_on_main_thread_done(ctx, ctxArgs, rtn));
    return;
  }
  return rtn;
};

var __emscripten_runtime_keepalive_clear = () => {
  noExitRuntime = false;
  runtimeKeepaliveCounter = 0;
};

var __emscripten_thread_cleanup = thread => {
  // Called when a thread needs to be cleaned up so it can be reused.
  // A thread is considered reusable when it either returns from its
  // entry point, calls pthread_exit, or acts upon a cancellation.
  // Detached threads are responsible for calling this themselves,
  // otherwise pthread_join is responsible for calling this.
  if (!ENVIRONMENT_IS_PTHREAD) cleanupThread(thread); else postMessage({
    cmd: 6,
    thread
  });
};

var __emscripten_thread_set_strongref = thread => {};

var timers = {};

var weedTimeOrigin = 0;

var _emscripten_get_now = () => weedTimeOrigin + performance.now();

function __setitimer_js(which, timeout_ms) {
  if (ENVIRONMENT_IS_PTHREAD) return proxyToMainThread(3, 0, 1, which, timeout_ms);
  // First, clear any existing timer.
  if (timers[which]) {
    clearTimeout(timers[which].id);
    delete timers[which];
  }
  // A timeout of zero simply cancels the current timeout so we have nothing
  // more to do.
  if (!timeout_ms) return 0;
  var id = setTimeout(() => {
    delete timers[which];
    callUserCallback(() => __emscripten_timeout(which, _emscripten_get_now()));
  }, timeout_ms);
  timers[which] = {
    id,
    timeout_ms
  };
  return 0;
}

var _emscripten_check_blocking_allowed = () => {};

var runtimeKeepalivePush = () => {
  runtimeKeepaliveCounter += 1;
};

var _emscripten_exit_with_live_runtime = () => {
  runtimeKeepalivePush();
  throw "unwind";
};

var abortOnCannotGrowMemory = requestedSize => {
  abort("OOM");
};

var getHeapMax = () => // Stay one Wasm page short of 4GB: while e.g. Chrome is able to allocate
// full 4GB Wasm memories, the size will wrap back to 0 bytes in Wasm side
// for any code that deals with heap sizes, which would require special
// casing all heap size related code to treat 0 specially.
2147483648;

var alignMemory = (size, alignment) => Math.ceil(size / alignment) * alignment;

var growMemory = size => {
  var oldHeapSize = wasmMemory.buffer.byteLength;
  var pages = ((size - oldHeapSize + 65535) / 65536) | 0;
  try {
    // round size grow request up to wasm page size (fixed 64KB per spec)
    wasmMemory.grow(pages);
    // .grow() takes a delta compared to the previous size
    updateMemoryViews();
    return 1;
  } catch (e) {}
};

/** @type {!Uint8Array} */ var HEAPU8;

var _emscripten_resize_heap = requestedSize => {
  var oldSize = (growMemViews(), HEAPU8).length;
  // With CAN_ADDRESS_2GB or MEMORY64, pointers are already unsigned.
  requestedSize >>>= 0;
  // With multithreaded builds, races can happen (another thread might increase the size
  // in between), so return a failure, and let the caller retry.
  if (requestedSize <= oldSize) {
    return false;
  }
  // Memory resize rules:
  // 1.  Always increase heap size to at least the requested size, rounded up
  //     to next page multiple.
  // 2a. If MEMORY_GROWTH_LINEAR_STEP == -1, excessively resize the heap
  //     geometrically: increase the heap size according to
  //     MEMORY_GROWTH_GEOMETRIC_STEP factor (default +20%), At most
  //     overreserve by MEMORY_GROWTH_GEOMETRIC_CAP bytes (default 96MB).
  // 2b. If MEMORY_GROWTH_LINEAR_STEP != -1, excessively resize the heap
  //     linearly: increase the heap size by at least
  //     MEMORY_GROWTH_LINEAR_STEP bytes.
  // 3.  Max size for the heap is capped at 2048MB-WASM_PAGE_SIZE, or by
  //     MAXIMUM_MEMORY, or by ASAN limit, depending on which is smallest
  // 4.  If we were unable to allocate as much memory, it may be due to
  //     over-eager decision to excessively reserve due to (3) above.
  //     Hence if an allocation fails, cut down on the amount of excess
  //     growth, in an attempt to succeed to perform a smaller allocation.
  // A limit is set for how much we can grow. We should not exceed that
  // (the wasm binary specifies it, so if we tried, we'd fail anyhow).
  var maxHeapSize = getHeapMax();
  if (requestedSize > maxHeapSize) {
    abortOnCannotGrowMemory(requestedSize);
  }
  // Loop through potential heap size increases. If we attempt a too eager
  // reservation that fails, cut down on the attempted size and reserve a
  // smaller bump instead. (max 3 times, chosen somewhat arbitrarily)
  for (var cutDown = 1; cutDown <= 4; cutDown *= 2) {
    var overGrownHeapSize = oldSize * (1 + .2 / cutDown);
    // ensure geometric growth
    // but limit overreserving (default to capping at +96MB overgrowth at most)
    overGrownHeapSize = Math.min(overGrownHeapSize, requestedSize + 100663296);
    var newSize = Math.min(maxHeapSize, alignMemory(Math.max(requestedSize, overGrownHeapSize), 65536));
    var replacement = growMemory(newSize);
    if (replacement) {
      return true;
    }
  }
  abortOnCannotGrowMemory(requestedSize);
};

var printCharBuffers = [ null, [], [] ];

var UTF8Decoder = globalThis.TextDecoder && new TextDecoder;

/**
   * heapOrArray is either a regular array, or a JavaScript typed array view.
   * @param {number} idx
   * @param {number=} maxBytesToRead
   * @param {boolean=} ignoreNul
   * @return {number}
   */ var findStringEnd = (heapOrArray, idx, maxBytesToRead, ignoreNul) => {
  var maxIdx = idx + maxBytesToRead;
  if (ignoreNul) return maxIdx;
  // TextDecoder needs to know the byte length in advance, it doesn't stop on
  // null terminator by itself.
  // As a tiny code save trick, compare idx against maxIdx using a negation,
  // so that maxBytesToRead=undefined/NaN means Infinity.
  while (heapOrArray[idx] && !(idx >= maxIdx)) ++idx;
  return idx;
};

/**
   * Given a pointer 'idx' to a null-terminated UTF8-encoded string in the given
   * array that contains uint8 values, returns a copy of that string as a
   * Javascript String object.
   * heapOrArray is either a regular array, or a JavaScript typed array view.
   * @param {number=} idx
   * @param {number=} maxBytesToRead
   * @param {boolean=} ignoreNul - If true, the function will not stop on a NUL character.
   * @return {string}
   */ var UTF8ArrayToString = (heapOrArray, idx = 0, maxBytesToRead, ignoreNul) => {
  var endPtr = findStringEnd(heapOrArray, idx, maxBytesToRead, ignoreNul);
  // When using conditional TextDecoder, skip it for short strings as the overhead of the native call is not worth it.
  if (endPtr - idx > 16 && heapOrArray.buffer && UTF8Decoder) {
    return UTF8Decoder.decode(heapOrArray.buffer instanceof ArrayBuffer ? heapOrArray.subarray(idx, endPtr) : heapOrArray.slice(idx, endPtr));
  }
  var str = "";
  while (idx < endPtr) {
    // For UTF8 byte structure, see:
    // http://en.wikipedia.org/wiki/UTF-8#Description
    // https://www.ietf.org/rfc/rfc2279.txt
    // https://tools.ietf.org/html/rfc3629
    var u0 = heapOrArray[idx++];
    if (!(u0 & 128)) {
      str += String.fromCharCode(u0);
      continue;
    }
    var u1 = heapOrArray[idx++] & 63;
    if ((u0 & 224) == 192) {
      str += String.fromCharCode(((u0 & 31) << 6) | u1);
      continue;
    }
    var u2 = heapOrArray[idx++] & 63;
    if ((u0 & 240) == 224) {
      u0 = ((u0 & 15) << 12) | (u1 << 6) | u2;
    } else {
      u0 = ((u0 & 7) << 18) | (u1 << 12) | (u2 << 6) | (heapOrArray[idx++] & 63);
    }
    if (u0 < 65536) {
      str += String.fromCharCode(u0);
    } else {
      var ch = u0 - 65536;
      str += String.fromCharCode(55296 | (ch >> 10), 56320 | (ch & 1023));
    }
  }
  return str;
};

var printChar = (stream, curr) => {
  var buffer = printCharBuffers[stream];
  if (curr === 0 || curr === 10) {
    (stream === 1 ? out : err)(UTF8ArrayToString(buffer));
    buffer.length = 0;
  } else {
    buffer.push(curr);
  }
};

/**
   * Given a pointer 'ptr' to a null-terminated UTF8-encoded string in the
   * emscripten HEAP, returns a copy of that string as a Javascript String object.
   *
   * @param {number} ptr
   * @param {number=} maxBytesToRead - An optional length that specifies the
   *   maximum number of bytes to read. You can omit this parameter to scan the
   *   string until the first 0 byte. If maxBytesToRead is passed, and the string
   *   at [ptr, ptr+maxBytesToReadr[ contains a null byte in the middle, then the
   *   string will cut short at that byte index.
   * @param {boolean=} ignoreNul - If true, the function will not stop on a NUL character.
   * @return {string}
   */ var UTF8ToString = (ptr, maxBytesToRead, ignoreNul) => ptr ? UTF8ArrayToString((growMemViews(), 
HEAPU8), ptr, maxBytesToRead, ignoreNul) : "";

function _fd_write(fd, iov, iovcnt, pnum) {
  if (ENVIRONMENT_IS_PTHREAD) return proxyToMainThread(4, 0, 1, fd, iov, iovcnt, pnum);
  // hack to support printf in SYSCALLS_REQUIRE_FILESYSTEM=0
  var num = 0;
  for (var i = 0; i < iovcnt; i++) {
    var ptr = (growMemViews(), HEAPU32)[((iov) >> 2)];
    var len = (growMemViews(), HEAPU32)[(((iov) + (4)) >> 2)];
    iov += 8;
    for (var j = 0; j < len; j++) {
      printChar(fd, (growMemViews(), HEAPU8)[ptr + j]);
    }
    num += len;
  }
  (growMemViews(), HEAPU32)[((pnum) >> 2)] = num;
  return 0;
}

var getCFunc = ident => {
  var func = Module["_" + ident];
  // closure exported function
  return func;
};

var writeArrayToMemory = (array, buffer) => {
  (growMemViews(), HEAP8).set(array, buffer);
};

var lengthBytesUTF8 = str => {
  var len = 0;
  for (var i = 0; i < str.length; ++i) {
    // Gotcha: charCodeAt returns a 16-bit word that is a UTF-16 encoded code
    // unit, not a Unicode code point of the character! So decode
    // UTF16->UTF32->UTF8.
    // See http://unicode.org/faq/utf_bom.html#utf16-3
    var c = str.charCodeAt(i);
    // possibly a lead surrogate
    if (c <= 127) {
      len++;
    } else if (c <= 2047) {
      len += 2;
    } else if (c >= 55296 && c <= 57343) {
      len += 4;
      ++i;
    } else {
      len += 3;
    }
  }
  return len;
};

var stringToUTF8Array = (str, heap, outIdx, maxBytesToWrite) => {
  // Parameter maxBytesToWrite is not optional. Negative values, 0, null,
  // undefined and false each don't write out any bytes.
  if (!(maxBytesToWrite > 0)) return 0;
  var startIdx = outIdx;
  var endIdx = outIdx + maxBytesToWrite - 1;
  // -1 for string null terminator.
  for (var i = 0; i < str.length; ++i) {
    // For UTF8 byte structure, see http://en.wikipedia.org/wiki/UTF-8#Description
    // and https://www.ietf.org/rfc/rfc2279.txt
    // and https://tools.ietf.org/html/rfc3629
    var u = str.codePointAt(i);
    if (u <= 127) {
      if (outIdx >= endIdx) break;
      heap[outIdx++] = u;
    } else if (u <= 2047) {
      if (outIdx + 1 >= endIdx) break;
      heap[outIdx++] = 192 | (u >> 6);
      heap[outIdx++] = 128 | (u & 63);
    } else if (u <= 65535) {
      if (outIdx + 2 >= endIdx) break;
      heap[outIdx++] = 224 | (u >> 12);
      heap[outIdx++] = 128 | ((u >> 6) & 63);
      heap[outIdx++] = 128 | (u & 63);
    } else {
      if (outIdx + 3 >= endIdx) break;
      heap[outIdx++] = 240 | (u >> 18);
      heap[outIdx++] = 128 | ((u >> 12) & 63);
      heap[outIdx++] = 128 | ((u >> 6) & 63);
      heap[outIdx++] = 128 | (u & 63);
      // Gotcha: if codePoint is over 0xFFFF, it is represented as a surrogate pair in UTF-16.
      // We need to manually skip over the second code unit for correct iteration.
      i++;
    }
  }
  // Null-terminate the pointer to the buffer.
  heap[outIdx] = 0;
  return outIdx - startIdx;
};

var stringToUTF8 = (str, outPtr, maxBytesToWrite) => stringToUTF8Array(str, (growMemViews(), 
HEAPU8), outPtr, maxBytesToWrite);

var stringToUTF8OnStack = str => {
  var size = lengthBytesUTF8(str) + 1;
  var ret = stackAlloc(size);
  stringToUTF8(str, ret, size);
  return ret;
};

/**
   * @param {string|null=} returnType
   * @param {Array=} argTypes
   * @param {Array=} args
   * @param {Object=} opts
   */ var ccall = (ident, returnType, argTypes, args, opts) => {
  // For fast lookup of conversion functions
  var toC = {
    "string": str => {
      var ret = 0;
      if (str !== null && str !== undefined && str !== 0) {
        // null string
        ret = stringToUTF8OnStack(str);
      }
      return ret;
    },
    "array": arr => {
      var ret = stackAlloc(arr.length);
      writeArrayToMemory(arr, ret);
      return ret;
    }
  };
  function convertReturnValue(ret) {
    if (returnType === "string") {
      return UTF8ToString(ret);
    }
    if (returnType === "boolean") return Boolean(ret);
    return ret;
  }
  var func = getCFunc(ident);
  var cArgs = [];
  var stack = 0;
  if (args) {
    for (var i = 0; i < args.length; i++) {
      var converter = toC[argTypes[i]];
      if (converter) {
        if (stack === 0) stack = stackSave();
        cArgs[i] = converter(args[i]);
      } else {
        cArgs[i] = args[i];
      }
    }
  }
  var ret = func(...cArgs);
  function onDone(ret) {
    if (stack !== 0) stackRestore(stack);
    return convertReturnValue(ret);
  }
  ret = onDone(ret);
  return ret;
};

/**
   * @param {string=} returnType
   * @param {Array=} argTypes
   * @param {Object=} opts
   */ var cwrap = (ident, returnType, argTypes, opts) => {
  // When the function takes numbers and returns a number, we can just return
  // the original function
  var numericArgs = !argTypes || argTypes.every(type => type === "number" || type === "boolean");
  var numericRet = returnType !== "string";
  if (numericRet && numericArgs && !opts) {
    return getCFunc(ident);
  }
  return (...args) => ccall(ident, returnType, argTypes, args, opts);
};

/** @type {!Float32Array} */ var HEAPF32;

PThread.init();

weedTimeOrigin = performance.timeOrigin;

// End JS library code
// include: postlibrary.js
// This file is included after the automatically-generated JS library code
// but before the wasm module is created.
{
  // With WASM_ESM_INTEGRATION this has to happen at the top level and not
  // delayed until processModuleArgs.
  initMemory();
  // Begin ATMODULES hooks
  if (Module["noExitRuntime"]) noExitRuntime = Module["noExitRuntime"];
  if (Module["print"]) out = Module["print"];
  if (Module["printErr"]) err = Module["printErr"];
  // End ATMODULES hooks
  if (Module["arguments"]) programArgs = Module["arguments"];
  if (Module["thisProgram"]) thisProgram = Module["thisProgram"];
  var preInit = Module["preInit"];
  if (preInit) {
    if (typeof preInit == "function") Module["preInit"] = preInit = [ preInit ];
    // Written as a loop so that preInit functions that themselves add more
    // preInit functions.  Is this actually needed?
    while (preInit.length > 0) {
      preInit.shift()();
    }
  }
}

// Begin runtime exports
Module["ccall"] = ccall;

Module["cwrap"] = cwrap;

// End runtime exports
// Begin JS library exports
// End JS library exports
// end include: postlibrary.js
// proxiedFunctionTable specifies the list of functions that can be called
// either synchronously or asynchronously from other threads in postMessage()d
// or internally queued events. This way a pthread in a Worker can synchronously
// access e.g. the DOM on the main thread.
var proxiedFunctionTable = [ _proc_exit, exitOnMainThread, pthreadCreateProxied, __setitimer_js, _fd_write ];

// Imports from the Wasm binary.
var _set_step_follows, _create_world, _world_enable_sleeping, _world_set_step_spin, _world_set_awake_reorder_interval, _set_body_speed_export, _bind_game_buffers, _free, _malloc, _create_body_box, _create_body_circle, _create_body, _create_body_polygon, _destroy_body, _body_set_transform, _body_teleport, _body_set_linear_velocity, _body_adjust_linear_velocity, _get_body_read_state_byte_offset, _body_read_state, _body_set_angular_velocity, _body_set_fixed_rotation, _body_set_type, _body_apply_force, _body_apply_force_center, _body_set_linear_damping, _body_set_angular_damping, _body_set_gravity_scale, _body_apply_linear_impulse, _body_apply_linear_impulse_center, _body_apply_angular_impulse, _body_apply_torque, _bodies_apply_accelerations, _bodies_apply_accelerations_u32, _body_set_awake, _body_set_filter, _body_set_friction, _body_set_restitution, _body_set_sleep_threshold, _world_set_hit_event_threshold, _world_explode, _joint_configure, _body_set_density, _body_add_shape_box, _body_set_shape_box, _body_add_shape_circle, _body_set_shape_circle, _body_add_shape_polygon, _body_set_shape_polygon, _body_set_chain, _body_clear_shapes, _overlap_aabb_into, _overlap_aabb, _overlap_circle, _overlap_box, _cast_ray_closest, _cast_ray_all, _cast_mover, _collide_mover, _create_revolute_joint, _create_distance_joint, _create_prismatic_joint_local, _create_weld_joint, _create_distance_joint_local, _create_revolute_joint_local, _create_weld_joint_local, _update_motor_joint, _update_distance_joint, _update_weld_joint, _destroy_joint, _get_joint_count, _step_world, _collide_world, _get_state_byte_offset, _get_sleeping_byte_offset, _bind_entity_lives, _get_body_lives_byte_offset, _get_channel_writers_byte_offset, _get_channel_writer_stride, _get_channel_writer_count, _get_born_velocity_byte_offset, _get_rotation_stamps_byte_offset, _get_rotation_stamp_count, _get_rotation_epoch_byte_offset, _get_rotation_block_shift, _get_meta_byte_offset, _get_body_capacity, _get_max_body_slots, _get_slot_count, _get_state_channel_offset, _get_meta_float_stride, _get_state_region_bytes, _get_meta_region_bytes, _get_joint_byte_offset, _get_joint_float_stride, _get_joint_region_bytes, _get_joint_capacity, _get_query_slots_byte_offset, _get_query_hits_byte_offset, _get_event_header_byte_offset, _get_contact_begin_byte_offset, _get_contact_end_byte_offset, _get_contact_hit_byte_offset, _get_sensor_begin_byte_offset, _get_sensor_end_byte_offset, _get_joint_events_byte_offset, _get_joint_event_capacity, _get_mover_planes_byte_offset, _get_query_capacity, _get_ray_hit_capacity, _get_query_hit_float_stride, _get_contact_event_capacity, _get_sensor_event_capacity, _get_contact_hit_capacity, _get_mover_plane_capacity, _get_mover_plane_float_stride, _get_event_header_int_count, _get_contact_pair_int_stride, _get_body_move_count, _get_body_move_byte_offset, _get_body_fell_asleep_byte_offset, _get_body_move_capacity, _get_awake_body_count, _get_profile_byte_offset, _get_profile_float_count, _get_counters_byte_offset, _get_counters_int_count, _create_particle_system, _destroy_particle_system, _create_particle_box, _create_particle_group_box, _create_particle_group_circle, _destroy_particle_group, _set_particle_sub_steps, _set_particle_tuning, _set_group_viscous_scale, _get_particle_group_slot_count, _get_particle_group_alive, _get_particle_group_particle_count, _get_particle_group_center_x, _get_particle_group_center_y, _get_particle_group_vx, _get_particle_group_vy, _get_particle_group_angular_velocity, _get_particle_group_angle, _get_particle_group_viscous_scale, _get_particle_group_first_index, _get_particle_group_last_index, _get_particle_group_flags, _join_particle_groups, _split_particle_group, _particle_apply_force, _particle_apply_linear_impulse, _particle_group_apply_force, _particle_group_apply_linear_impulse, _particle_query_aabb, _particle_ray_cast, _get_particle_query_hit, _get_particle_query_hits_byte_offset, _get_sync_particle_groups_max, _get_sync_particle_groups_byte_offset, _sync_active_particle_groups, _cull_particles_outside_bounds, _get_particle_weight_byte_offset, _restore_particles, _get_particle_group_index_byte_offset, _get_particle_rest_offset_byte_offset, _get_particle_pair_count, _copy_particle_group_slots, _copy_particle_pairs, _restore_particle_groups_and_pairs, _get_particle_count, _get_liquidfun_step_ms, _get_lf_worker_count, _get_lf_body_contact_count, _get_lf_query_shape_count, _get_lf_overlap_aabb_calls, _get_lf_apply_impulse_calls, _get_lf_world_point_velocity_calls, _get_lf_body_prop_calls, _set_lf_skip_body_impulse, _set_lf_skip_body_velocity, _set_lf_reuse_query_across_substeps, _get_lf_pass_ms, _get_lf_particle_contact_count, _set_lf_skip_pass, _set_lf_reuse_particle_contacts, _set_lf_pass_profile, _get_particle_capacity, _get_particle_radius, _get_particle_count_byte_offset, _get_particle_pos_byte_offset, _get_particle_vel_byte_offset, _get_particle_flags_byte_offset, _get_particle_x_byte_offset, _get_particle_origin_byte_offset, _particle_reordered, _reset_particle_origins, _get_particle_alpha_byte_offset, _get_particle_remaining_life_byte_offset, _get_particle_total_life_byte_offset, _get_particle_y_byte_offset, _get_particle_vx_byte_offset, _get_particle_vy_byte_offset, _get_particle_user_data_byte_offset, _get_particle_color_byte_offset, _get_particle_viscous_scale_byte_offset, _set_particle_user_data, _set_particle_user_data_range, _set_particle_color, _set_particle_color_range, _set_particle_flags, _set_particle_viscous_scale, _set_particle_viscous_scale_range, _set_particle_group_flags, _destroy_particle, _create_particle, _particle_apply_force_range, _particle_apply_linear_impulse_range, _set_particle_extra_tuning, _get_extract_indices_byte_offset, _get_extract_indices_max, _extract_particles, _weedjs_heap_bytes_used, _weedjs_memory_peak_bytes, _snapshot_previous_pose, _publish_pose, __emscripten_tls_init, _pthread_self, __emscripten_thread_init, ___set_thread_state, __emscripten_thread_crashed, __emscripten_run_js_on_main_thread_done, __emscripten_run_js_on_main_thread, __emscripten_thread_free_data, __emscripten_thread_exit, __emscripten_timeout, __emscripten_check_mailbox, _emscripten_stack_set_limits, __emscripten_stack_restore, __emscripten_stack_alloc, _emscripten_stack_get_current, __indirect_function_table, wasmTable;

function assignWasmExports(wasmExports) {
  _set_step_follows = Module["_set_step_follows"] = wasmExports["t"];
  _create_world = Module["_create_world"] = wasmExports["u"];
  _world_enable_sleeping = Module["_world_enable_sleeping"] = wasmExports["v"];
  _world_set_step_spin = Module["_world_set_step_spin"] = wasmExports["w"];
  _world_set_awake_reorder_interval = Module["_world_set_awake_reorder_interval"] = wasmExports["x"];
  _set_body_speed_export = Module["_set_body_speed_export"] = wasmExports["y"];
  _bind_game_buffers = Module["_bind_game_buffers"] = wasmExports["z"];
  _free = Module["_free"] = wasmExports["A"];
  _malloc = Module["_malloc"] = wasmExports["B"];
  _create_body_box = Module["_create_body_box"] = wasmExports["C"];
  _create_body_circle = Module["_create_body_circle"] = wasmExports["D"];
  _create_body = Module["_create_body"] = wasmExports["E"];
  _create_body_polygon = Module["_create_body_polygon"] = wasmExports["F"];
  _destroy_body = Module["_destroy_body"] = wasmExports["G"];
  _body_set_transform = Module["_body_set_transform"] = wasmExports["H"];
  _body_teleport = Module["_body_teleport"] = wasmExports["I"];
  _body_set_linear_velocity = Module["_body_set_linear_velocity"] = wasmExports["J"];
  _body_adjust_linear_velocity = Module["_body_adjust_linear_velocity"] = wasmExports["K"];
  _get_body_read_state_byte_offset = Module["_get_body_read_state_byte_offset"] = wasmExports["L"];
  _body_read_state = Module["_body_read_state"] = wasmExports["M"];
  _body_set_angular_velocity = Module["_body_set_angular_velocity"] = wasmExports["N"];
  _body_set_fixed_rotation = Module["_body_set_fixed_rotation"] = wasmExports["O"];
  _body_set_type = Module["_body_set_type"] = wasmExports["P"];
  _body_apply_force = Module["_body_apply_force"] = wasmExports["Q"];
  _body_apply_force_center = Module["_body_apply_force_center"] = wasmExports["R"];
  _body_set_linear_damping = Module["_body_set_linear_damping"] = wasmExports["S"];
  _body_set_angular_damping = Module["_body_set_angular_damping"] = wasmExports["T"];
  _body_set_gravity_scale = Module["_body_set_gravity_scale"] = wasmExports["U"];
  _body_apply_linear_impulse = Module["_body_apply_linear_impulse"] = wasmExports["V"];
  _body_apply_linear_impulse_center = Module["_body_apply_linear_impulse_center"] = wasmExports["W"];
  _body_apply_angular_impulse = Module["_body_apply_angular_impulse"] = wasmExports["X"];
  _body_apply_torque = Module["_body_apply_torque"] = wasmExports["Y"];
  _bodies_apply_accelerations = Module["_bodies_apply_accelerations"] = wasmExports["Z"];
  _bodies_apply_accelerations_u32 = Module["_bodies_apply_accelerations_u32"] = wasmExports["_"];
  _body_set_awake = Module["_body_set_awake"] = wasmExports["$"];
  _body_set_filter = Module["_body_set_filter"] = wasmExports["aa"];
  _body_set_friction = Module["_body_set_friction"] = wasmExports["ba"];
  _body_set_restitution = Module["_body_set_restitution"] = wasmExports["ca"];
  _body_set_sleep_threshold = Module["_body_set_sleep_threshold"] = wasmExports["da"];
  _world_set_hit_event_threshold = Module["_world_set_hit_event_threshold"] = wasmExports["ea"];
  _world_explode = Module["_world_explode"] = wasmExports["fa"];
  _joint_configure = Module["_joint_configure"] = wasmExports["ga"];
  _body_set_density = Module["_body_set_density"] = wasmExports["ha"];
  _body_add_shape_box = Module["_body_add_shape_box"] = wasmExports["ia"];
  _body_set_shape_box = Module["_body_set_shape_box"] = wasmExports["ja"];
  _body_add_shape_circle = Module["_body_add_shape_circle"] = wasmExports["ka"];
  _body_set_shape_circle = Module["_body_set_shape_circle"] = wasmExports["la"];
  _body_add_shape_polygon = Module["_body_add_shape_polygon"] = wasmExports["ma"];
  _body_set_shape_polygon = Module["_body_set_shape_polygon"] = wasmExports["na"];
  _body_set_chain = Module["_body_set_chain"] = wasmExports["oa"];
  _body_clear_shapes = Module["_body_clear_shapes"] = wasmExports["pa"];
  _overlap_aabb_into = Module["_overlap_aabb_into"] = wasmExports["qa"];
  _overlap_aabb = Module["_overlap_aabb"] = wasmExports["ra"];
  _overlap_circle = Module["_overlap_circle"] = wasmExports["sa"];
  _overlap_box = Module["_overlap_box"] = wasmExports["ta"];
  _cast_ray_closest = Module["_cast_ray_closest"] = wasmExports["ua"];
  _cast_ray_all = Module["_cast_ray_all"] = wasmExports["va"];
  _cast_mover = Module["_cast_mover"] = wasmExports["wa"];
  _collide_mover = Module["_collide_mover"] = wasmExports["xa"];
  _create_revolute_joint = Module["_create_revolute_joint"] = wasmExports["ya"];
  _create_distance_joint = Module["_create_distance_joint"] = wasmExports["za"];
  _create_prismatic_joint_local = Module["_create_prismatic_joint_local"] = wasmExports["Aa"];
  _create_weld_joint = Module["_create_weld_joint"] = wasmExports["Ba"];
  _create_distance_joint_local = Module["_create_distance_joint_local"] = wasmExports["Ca"];
  _create_revolute_joint_local = Module["_create_revolute_joint_local"] = wasmExports["Da"];
  _create_weld_joint_local = Module["_create_weld_joint_local"] = wasmExports["Ea"];
  _update_motor_joint = Module["_update_motor_joint"] = wasmExports["Fa"];
  _update_distance_joint = Module["_update_distance_joint"] = wasmExports["Ga"];
  _update_weld_joint = Module["_update_weld_joint"] = wasmExports["Ha"];
  _destroy_joint = Module["_destroy_joint"] = wasmExports["Ia"];
  _get_joint_count = Module["_get_joint_count"] = wasmExports["Ja"];
  _step_world = Module["_step_world"] = wasmExports["Ka"];
  _collide_world = Module["_collide_world"] = wasmExports["La"];
  _get_state_byte_offset = Module["_get_state_byte_offset"] = wasmExports["Ma"];
  _get_sleeping_byte_offset = Module["_get_sleeping_byte_offset"] = wasmExports["Na"];
  _bind_entity_lives = Module["_bind_entity_lives"] = wasmExports["Oa"];
  _get_body_lives_byte_offset = Module["_get_body_lives_byte_offset"] = wasmExports["Pa"];
  _get_channel_writers_byte_offset = Module["_get_channel_writers_byte_offset"] = wasmExports["Qa"];
  _get_channel_writer_stride = Module["_get_channel_writer_stride"] = wasmExports["Ra"];
  _get_channel_writer_count = Module["_get_channel_writer_count"] = wasmExports["Sa"];
  _get_born_velocity_byte_offset = Module["_get_born_velocity_byte_offset"] = wasmExports["Ta"];
  _get_rotation_stamps_byte_offset = Module["_get_rotation_stamps_byte_offset"] = wasmExports["Ua"];
  _get_rotation_stamp_count = Module["_get_rotation_stamp_count"] = wasmExports["Va"];
  _get_rotation_epoch_byte_offset = Module["_get_rotation_epoch_byte_offset"] = wasmExports["Wa"];
  _get_rotation_block_shift = Module["_get_rotation_block_shift"] = wasmExports["Xa"];
  _get_meta_byte_offset = Module["_get_meta_byte_offset"] = wasmExports["Ya"];
  _get_body_capacity = Module["_get_body_capacity"] = wasmExports["Za"];
  _get_max_body_slots = Module["_get_max_body_slots"] = wasmExports["_a"];
  _get_slot_count = Module["_get_slot_count"] = wasmExports["$a"];
  _get_state_channel_offset = Module["_get_state_channel_offset"] = wasmExports["ab"];
  _get_meta_float_stride = Module["_get_meta_float_stride"] = wasmExports["bb"];
  _get_state_region_bytes = Module["_get_state_region_bytes"] = wasmExports["cb"];
  _get_meta_region_bytes = Module["_get_meta_region_bytes"] = wasmExports["db"];
  _get_joint_byte_offset = Module["_get_joint_byte_offset"] = wasmExports["eb"];
  _get_joint_float_stride = Module["_get_joint_float_stride"] = wasmExports["fb"];
  _get_joint_region_bytes = Module["_get_joint_region_bytes"] = wasmExports["gb"];
  _get_joint_capacity = Module["_get_joint_capacity"] = wasmExports["hb"];
  _get_query_slots_byte_offset = Module["_get_query_slots_byte_offset"] = wasmExports["ib"];
  _get_query_hits_byte_offset = Module["_get_query_hits_byte_offset"] = wasmExports["jb"];
  _get_event_header_byte_offset = Module["_get_event_header_byte_offset"] = wasmExports["kb"];
  _get_contact_begin_byte_offset = Module["_get_contact_begin_byte_offset"] = wasmExports["lb"];
  _get_contact_end_byte_offset = Module["_get_contact_end_byte_offset"] = wasmExports["mb"];
  _get_contact_hit_byte_offset = Module["_get_contact_hit_byte_offset"] = wasmExports["nb"];
  _get_sensor_begin_byte_offset = Module["_get_sensor_begin_byte_offset"] = wasmExports["ob"];
  _get_sensor_end_byte_offset = Module["_get_sensor_end_byte_offset"] = wasmExports["pb"];
  _get_joint_events_byte_offset = Module["_get_joint_events_byte_offset"] = wasmExports["qb"];
  _get_joint_event_capacity = Module["_get_joint_event_capacity"] = wasmExports["rb"];
  _get_mover_planes_byte_offset = Module["_get_mover_planes_byte_offset"] = wasmExports["sb"];
  _get_query_capacity = Module["_get_query_capacity"] = wasmExports["tb"];
  _get_ray_hit_capacity = Module["_get_ray_hit_capacity"] = wasmExports["ub"];
  _get_query_hit_float_stride = Module["_get_query_hit_float_stride"] = wasmExports["vb"];
  _get_contact_event_capacity = Module["_get_contact_event_capacity"] = wasmExports["wb"];
  _get_sensor_event_capacity = Module["_get_sensor_event_capacity"] = wasmExports["xb"];
  _get_contact_hit_capacity = Module["_get_contact_hit_capacity"] = wasmExports["yb"];
  _get_mover_plane_capacity = Module["_get_mover_plane_capacity"] = wasmExports["zb"];
  _get_mover_plane_float_stride = Module["_get_mover_plane_float_stride"] = wasmExports["Ab"];
  _get_event_header_int_count = Module["_get_event_header_int_count"] = wasmExports["Bb"];
  _get_contact_pair_int_stride = Module["_get_contact_pair_int_stride"] = wasmExports["Cb"];
  _get_body_move_count = Module["_get_body_move_count"] = wasmExports["Db"];
  _get_body_move_byte_offset = Module["_get_body_move_byte_offset"] = wasmExports["Eb"];
  _get_body_fell_asleep_byte_offset = Module["_get_body_fell_asleep_byte_offset"] = wasmExports["Fb"];
  _get_body_move_capacity = Module["_get_body_move_capacity"] = wasmExports["Gb"];
  _get_awake_body_count = Module["_get_awake_body_count"] = wasmExports["Hb"];
  _get_profile_byte_offset = Module["_get_profile_byte_offset"] = wasmExports["Ib"];
  _get_profile_float_count = Module["_get_profile_float_count"] = wasmExports["Jb"];
  _get_counters_byte_offset = Module["_get_counters_byte_offset"] = wasmExports["Kb"];
  _get_counters_int_count = Module["_get_counters_int_count"] = wasmExports["Lb"];
  _create_particle_system = Module["_create_particle_system"] = wasmExports["Mb"];
  _destroy_particle_system = Module["_destroy_particle_system"] = wasmExports["Nb"];
  _create_particle_box = Module["_create_particle_box"] = wasmExports["Ob"];
  _create_particle_group_box = Module["_create_particle_group_box"] = wasmExports["Pb"];
  _create_particle_group_circle = Module["_create_particle_group_circle"] = wasmExports["Qb"];
  _destroy_particle_group = Module["_destroy_particle_group"] = wasmExports["Rb"];
  _set_particle_sub_steps = Module["_set_particle_sub_steps"] = wasmExports["Sb"];
  _set_particle_tuning = Module["_set_particle_tuning"] = wasmExports["Tb"];
  _set_group_viscous_scale = Module["_set_group_viscous_scale"] = wasmExports["Ub"];
  _get_particle_group_slot_count = Module["_get_particle_group_slot_count"] = wasmExports["Vb"];
  _get_particle_group_alive = Module["_get_particle_group_alive"] = wasmExports["Wb"];
  _get_particle_group_particle_count = Module["_get_particle_group_particle_count"] = wasmExports["Xb"];
  _get_particle_group_center_x = Module["_get_particle_group_center_x"] = wasmExports["Yb"];
  _get_particle_group_center_y = Module["_get_particle_group_center_y"] = wasmExports["Zb"];
  _get_particle_group_vx = Module["_get_particle_group_vx"] = wasmExports["_b"];
  _get_particle_group_vy = Module["_get_particle_group_vy"] = wasmExports["$b"];
  _get_particle_group_angular_velocity = Module["_get_particle_group_angular_velocity"] = wasmExports["ac"];
  _get_particle_group_angle = Module["_get_particle_group_angle"] = wasmExports["bc"];
  _get_particle_group_viscous_scale = Module["_get_particle_group_viscous_scale"] = wasmExports["cc"];
  _get_particle_group_first_index = Module["_get_particle_group_first_index"] = wasmExports["dc"];
  _get_particle_group_last_index = Module["_get_particle_group_last_index"] = wasmExports["ec"];
  _get_particle_group_flags = Module["_get_particle_group_flags"] = wasmExports["fc"];
  _join_particle_groups = Module["_join_particle_groups"] = wasmExports["gc"];
  _split_particle_group = Module["_split_particle_group"] = wasmExports["hc"];
  _particle_apply_force = Module["_particle_apply_force"] = wasmExports["ic"];
  _particle_apply_linear_impulse = Module["_particle_apply_linear_impulse"] = wasmExports["jc"];
  _particle_group_apply_force = Module["_particle_group_apply_force"] = wasmExports["kc"];
  _particle_group_apply_linear_impulse = Module["_particle_group_apply_linear_impulse"] = wasmExports["lc"];
  _particle_query_aabb = Module["_particle_query_aabb"] = wasmExports["mc"];
  _particle_ray_cast = Module["_particle_ray_cast"] = wasmExports["nc"];
  _get_particle_query_hit = Module["_get_particle_query_hit"] = wasmExports["oc"];
  _get_particle_query_hits_byte_offset = Module["_get_particle_query_hits_byte_offset"] = wasmExports["pc"];
  _get_sync_particle_groups_max = Module["_get_sync_particle_groups_max"] = wasmExports["qc"];
  _get_sync_particle_groups_byte_offset = Module["_get_sync_particle_groups_byte_offset"] = wasmExports["rc"];
  _sync_active_particle_groups = Module["_sync_active_particle_groups"] = wasmExports["sc"];
  _cull_particles_outside_bounds = Module["_cull_particles_outside_bounds"] = wasmExports["tc"];
  _get_particle_weight_byte_offset = Module["_get_particle_weight_byte_offset"] = wasmExports["uc"];
  _restore_particles = Module["_restore_particles"] = wasmExports["vc"];
  _get_particle_group_index_byte_offset = Module["_get_particle_group_index_byte_offset"] = wasmExports["wc"];
  _get_particle_rest_offset_byte_offset = Module["_get_particle_rest_offset_byte_offset"] = wasmExports["xc"];
  _get_particle_pair_count = Module["_get_particle_pair_count"] = wasmExports["yc"];
  _copy_particle_group_slots = Module["_copy_particle_group_slots"] = wasmExports["zc"];
  _copy_particle_pairs = Module["_copy_particle_pairs"] = wasmExports["Ac"];
  _restore_particle_groups_and_pairs = Module["_restore_particle_groups_and_pairs"] = wasmExports["Bc"];
  _get_particle_count = Module["_get_particle_count"] = wasmExports["Cc"];
  _get_liquidfun_step_ms = Module["_get_liquidfun_step_ms"] = wasmExports["Dc"];
  _get_lf_worker_count = Module["_get_lf_worker_count"] = wasmExports["Ec"];
  _get_lf_body_contact_count = Module["_get_lf_body_contact_count"] = wasmExports["Fc"];
  _get_lf_query_shape_count = Module["_get_lf_query_shape_count"] = wasmExports["Gc"];
  _get_lf_overlap_aabb_calls = Module["_get_lf_overlap_aabb_calls"] = wasmExports["Hc"];
  _get_lf_apply_impulse_calls = Module["_get_lf_apply_impulse_calls"] = wasmExports["Ic"];
  _get_lf_world_point_velocity_calls = Module["_get_lf_world_point_velocity_calls"] = wasmExports["Jc"];
  _get_lf_body_prop_calls = Module["_get_lf_body_prop_calls"] = wasmExports["Kc"];
  _set_lf_skip_body_impulse = Module["_set_lf_skip_body_impulse"] = wasmExports["Lc"];
  _set_lf_skip_body_velocity = Module["_set_lf_skip_body_velocity"] = wasmExports["Mc"];
  _set_lf_reuse_query_across_substeps = Module["_set_lf_reuse_query_across_substeps"] = wasmExports["Nc"];
  _get_lf_pass_ms = Module["_get_lf_pass_ms"] = wasmExports["Oc"];
  _get_lf_particle_contact_count = Module["_get_lf_particle_contact_count"] = wasmExports["Pc"];
  _set_lf_skip_pass = Module["_set_lf_skip_pass"] = wasmExports["Qc"];
  _set_lf_reuse_particle_contacts = Module["_set_lf_reuse_particle_contacts"] = wasmExports["Rc"];
  _set_lf_pass_profile = Module["_set_lf_pass_profile"] = wasmExports["Sc"];
  _get_particle_capacity = Module["_get_particle_capacity"] = wasmExports["Tc"];
  _get_particle_radius = Module["_get_particle_radius"] = wasmExports["Uc"];
  _get_particle_count_byte_offset = Module["_get_particle_count_byte_offset"] = wasmExports["Vc"];
  _get_particle_pos_byte_offset = Module["_get_particle_pos_byte_offset"] = wasmExports["Wc"];
  _get_particle_vel_byte_offset = Module["_get_particle_vel_byte_offset"] = wasmExports["Xc"];
  _get_particle_flags_byte_offset = Module["_get_particle_flags_byte_offset"] = wasmExports["Yc"];
  _get_particle_x_byte_offset = Module["_get_particle_x_byte_offset"] = wasmExports["Zc"];
  _get_particle_origin_byte_offset = Module["_get_particle_origin_byte_offset"] = wasmExports["_c"];
  _particle_reordered = Module["_particle_reordered"] = wasmExports["$c"];
  _reset_particle_origins = Module["_reset_particle_origins"] = wasmExports["ad"];
  _get_particle_alpha_byte_offset = Module["_get_particle_alpha_byte_offset"] = wasmExports["bd"];
  _get_particle_remaining_life_byte_offset = Module["_get_particle_remaining_life_byte_offset"] = wasmExports["cd"];
  _get_particle_total_life_byte_offset = Module["_get_particle_total_life_byte_offset"] = wasmExports["dd"];
  _get_particle_y_byte_offset = Module["_get_particle_y_byte_offset"] = wasmExports["ed"];
  _get_particle_vx_byte_offset = Module["_get_particle_vx_byte_offset"] = wasmExports["fd"];
  _get_particle_vy_byte_offset = Module["_get_particle_vy_byte_offset"] = wasmExports["gd"];
  _get_particle_user_data_byte_offset = Module["_get_particle_user_data_byte_offset"] = wasmExports["hd"];
  _get_particle_color_byte_offset = Module["_get_particle_color_byte_offset"] = wasmExports["id"];
  _get_particle_viscous_scale_byte_offset = Module["_get_particle_viscous_scale_byte_offset"] = wasmExports["jd"];
  _set_particle_user_data = Module["_set_particle_user_data"] = wasmExports["kd"];
  _set_particle_user_data_range = Module["_set_particle_user_data_range"] = wasmExports["ld"];
  _set_particle_color = Module["_set_particle_color"] = wasmExports["md"];
  _set_particle_color_range = Module["_set_particle_color_range"] = wasmExports["nd"];
  _set_particle_flags = Module["_set_particle_flags"] = wasmExports["od"];
  _set_particle_viscous_scale = Module["_set_particle_viscous_scale"] = wasmExports["pd"];
  _set_particle_viscous_scale_range = Module["_set_particle_viscous_scale_range"] = wasmExports["qd"];
  _set_particle_group_flags = Module["_set_particle_group_flags"] = wasmExports["rd"];
  _destroy_particle = Module["_destroy_particle"] = wasmExports["sd"];
  _create_particle = Module["_create_particle"] = wasmExports["td"];
  _particle_apply_force_range = Module["_particle_apply_force_range"] = wasmExports["ud"];
  _particle_apply_linear_impulse_range = Module["_particle_apply_linear_impulse_range"] = wasmExports["vd"];
  _set_particle_extra_tuning = Module["_set_particle_extra_tuning"] = wasmExports["wd"];
  _get_extract_indices_byte_offset = Module["_get_extract_indices_byte_offset"] = wasmExports["xd"];
  _get_extract_indices_max = Module["_get_extract_indices_max"] = wasmExports["yd"];
  _extract_particles = Module["_extract_particles"] = wasmExports["zd"];
  _weedjs_heap_bytes_used = Module["_weedjs_heap_bytes_used"] = wasmExports["Ad"];
  _weedjs_memory_peak_bytes = Module["_weedjs_memory_peak_bytes"] = wasmExports["Bd"];
  _snapshot_previous_pose = Module["_snapshot_previous_pose"] = wasmExports["Cd"];
  _publish_pose = Module["_publish_pose"] = wasmExports["Dd"];
  __emscripten_tls_init = wasmExports["Ed"];
  _pthread_self = wasmExports["Fd"];
  __emscripten_thread_init = wasmExports["Gd"];
  ___set_thread_state = wasmExports["Hd"];
  __emscripten_thread_crashed = wasmExports["Id"];
  __emscripten_run_js_on_main_thread_done = wasmExports["Kd"];
  __emscripten_run_js_on_main_thread = wasmExports["Ld"];
  __emscripten_thread_free_data = wasmExports["Md"];
  __emscripten_thread_exit = wasmExports["Nd"];
  __emscripten_timeout = wasmExports["Od"];
  __emscripten_check_mailbox = wasmExports["Pd"];
  _emscripten_stack_set_limits = wasmExports["Qd"];
  __emscripten_stack_restore = wasmExports["Rd"];
  __emscripten_stack_alloc = wasmExports["Sd"];
  _emscripten_stack_get_current = wasmExports["Td"];
  __indirect_function_table = wasmTable = wasmExports["Jd"];
}

var wasmImports;

function assignWasmImports() {
  wasmImports = {
    /** @export */ e: ___pthread_create_js,
    /** @export */ n: __abort_js,
    /** @export */ h: __emscripten_init_main_thread_js,
    /** @export */ p: __emscripten_notify_mailbox_postmessage,
    /** @export */ c: __emscripten_receive_on_main_thread_js,
    /** @export */ l: __emscripten_runtime_keepalive_clear,
    /** @export */ q: __emscripten_thread_cleanup,
    /** @export */ g: __emscripten_thread_mailbox_await,
    /** @export */ r: __emscripten_thread_set_strongref,
    /** @export */ m: __setitimer_js,
    /** @export */ f: _emscripten_check_blocking_allowed,
    /** @export */ j: _emscripten_exit_with_live_runtime,
    /** @export */ b: _emscripten_get_now,
    /** @export */ o: _emscripten_resize_heap,
    /** @export */ d: _exit,
    /** @export */ i: _fd_write,
    /** @export */ a: wasmMemory,
    /** @export */ k: _proc_exit
  };
}

// include: postamble.js
// === Auto-generated postamble setup entry stuff ===
async function run() {
  if ((ENVIRONMENT_IS_PTHREAD)) {
    initRuntime();
    return;
  }
  preRun();
  var setStatus = Module["setStatus"];
  if (setStatus) {
    setStatus("Running...");
    // Yield to the event loop to allow the browser to paint "Running..."
    await new Promise(resolve => setTimeout(resolve, 1));
    // Then we want to clear the status text, but only after the rest of this function runs.
    setTimeout(setStatus, 1, "");
  }
  if (ABORT) return;
  initRuntime();
  Module["onRuntimeInitialized"]?.();
  postRun();
}

var wasmExports;

if ((!(ENVIRONMENT_IS_PTHREAD))) {
  // Call createWasm on startup if we are the main thread.
  // Worker threads call this once they receive the module via postMessage
  // In modularize mode the generated code is within a factory function so we
  // can use await here (since it's not top-level-await).
  wasmExports = await createWasm();
  await run();
}

// end include: postamble.js
// include: D:/xampp/htdocs/Box2d_3.2_C_-_liquidfun/wasm/weed_post.js
// Appended to box2dWasm.js via --post-js when building for WeedJS (CMakeLists.txt, BOX2D_WEED_INTEGRATION). The glue
// is an ES module (-sEXPORT_ES6 -sMODULARIZE): WeedJS's physics worker (src/box2d/physicsWorker.js) imports it and
// calls its default export with the Module object its host fills (the memory, the abort handler, and in the
// single-file bundle the wasm's bytes). This text runs inside that factory, on the physics worker and on every pthread.
// weedPthreadFromOwnUrl: Emscripten starts a pthread with new Worker(new URL('box2dWasm.js', import.meta.url)), which
// cannot resolve against a blob: URL (the single-file bundle imports the glue from one). A pthread starts from the
// glue's own URL instead, whatever it is: a file, a blob, with its query. It runs the glue alone (name 'em-pthread',
// the glue's own entry at its end), never WeedJS's code.
PThread.allocateUnusedWorker = function weedPthreadFromOwnUrl() {
  var worker = new Worker(import.meta.url, {
    type: "module",
    name: "em-pthread"
  });
  PThread.unusedWorkers.push(worker);
  return worker;
};


  return Module;
}

// Export using a UMD style export, or ES6 exports if selected
export default createBox2dModule;

// Create code for detecting if we are running in a pthread.
// Normally this detection is done when the module is itself run but
// when running in MODULARIZE mode we need use this to know if we should
// run the module constructor on startup (true only for pthreads).
var isPthread = globalThis.name == 'em-pthread';

isPthread && createBox2dModule();

