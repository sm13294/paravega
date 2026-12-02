// VegaFusion's Vega glue (vegafusion-wasm/js/vega_utils.js at tag v2.0.3 of
// github.com/vega/vegafusion, BSD-3-Clause). The published vegafusion-wasm 2.0.3
// package imports this file but does not contain it. Two additions for the
// benchmark, marked "bench": a count of the updates sent to the runtime (one per
// call of a client-to-server listener) and of the responses written back into
// the view, so that the page can wait until the runtime has answered.

import { truthy } from "vega-util"
import * as grpcWeb from 'grpc-web';

import _ from "lodash"

// bench: updates sent to the runtime and responses written back.
export const vfStats = { sent: 0, received: 0, waiters: [] };
let responseOpen = false;
function markResponse() {
    if (responseOpen) return;
    responseOpen = true;
    // One response sets several values in one synchronous loop (update_view).
    queueMicrotask(() => {
        responseOpen = false;
        vfStats.received++;
        const w = vfStats.waiters; vfStats.waiters = [];
        for (const f of w) f();
    });
}
function countSent(handler) {
    return (...args) => { vfStats.sent++; return handler(...args); };
}

export function localTimezone() {
    return Intl.DateTimeFormat().resolvedOptions().timeZone
}

// JSON Serialize Dates to milliseconds
Object.defineProperty(Date.prototype, "toJSON", {value: function() {return this.getTime()}})

function getNestedRuntime(view, scope) {
    // name is an array that may have leading integer group indices
    var runtime = view._runtime;
    for (const index of scope) {
        runtime = runtime.subcontext[index];
    }
    return runtime
}

function lookupSignalOp(view, name, scope) {
    // name is an array that may have leading integer group indices
    let parent_runtime = getNestedRuntime(view, scope);
    return parent_runtime.signals[name] ?? null;
}

function dataref(view, name, scope) {
    // name is an array that may have leading integer group indices
    let parent_runtime = getNestedRuntime(view, scope);
    return parent_runtime.data[name];
}

export function getSignalValue(view, name, scope) {
    let signal_op = lookupSignalOp(view, name, scope);
    return _.cloneDeep(signal_op.value)
}

export function setSignalValue(view, name, scope, value) {
    let signal_op = lookupSignalOp(view, name, scope);
    markResponse(); // bench
    view.update(signal_op, value);
}

export function getDataValue(view, name, scope) {
    let data_op = dataref(view, name, scope);
    return _.cloneDeep(data_op.values.value)
}

export function setDataValue(view, name, scope, value) {
    let dataset = dataref(view, name, scope);
    markResponse(); // bench
    let changeset = view.changeset().remove(truthy).insert(value)
    dataset.modified = true;
    view.pulse(dataset.input, changeset);
}

export function addSignalListener(view, name, scope, handler, wait, maxWait) {
    let signal_op = lookupSignalOp(view, name, scope);
    let options = {};
    if (maxWait) {
        options["maxWait"] = maxWait;
    }

    return addOperatorListener(
        view,
        name,
        signal_op,
        _.debounce(countSent(handler), wait, options) /* bench: countSent */,
    );
}

export function addDataListener(view, name, scope, handler, wait, maxWait) {
    let dataset = dataref(view, name, scope).values;
    let options = {};
    if (maxWait) {
        options["maxWait"] = maxWait;
    }
    return addOperatorListener(
        view,
        name,
        dataset,
        _.debounce(countSent(handler), wait, options) /* bench: countSent */,
    );
}

// Private helpers from Vega
function findOperatorHandler(op, handler) {
    const h = (op._targets || [])
        .filter(op => op._update && op._update.handler === handler);
    return h.length ? h[0] : null;
}

function addOperatorListener(view, name, op, handler) {
    let h = findOperatorHandler(op, handler);
    if (!h) {
        h = trap(view, () => handler(name, op.value));
        h.handler = handler;
        view.on(op, null, h);
    }
    return view;
}

function trap(view, fn) {
    return !fn ? null : function() {
        try {
            fn.apply(this, arguments);
        } catch (error) {
            view.error(error);
        }
    };
}

// Other utility functions
export function make_grpc_send_message_fn(client, hostname) {
    let send_message_grpc = async (send_msg_bytes) => {
        let grpc_route = '/services.VegaFusionRuntime/TaskGraphQuery'

        // Make custom MethodDescriptor with all required properties
        const methodDescriptor = new grpcWeb.MethodDescriptor(
            grpc_route,
            grpcWeb.MethodType.UNARY,
            Uint8Array,
            Uint8Array,
            (req) => req,
            (res) => res,
        );

        return await client.thenableCall(
            hostname + grpc_route,
            send_msg_bytes,
            {},
            methodDescriptor,
        )
    }
    return send_message_grpc
}
