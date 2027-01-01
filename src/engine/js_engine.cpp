#include <fstream>
#include <filesystem>
#include <yurba/html/js/engine.h>
#include <intrin.h>
#include <yurba/html/js/cors.h>
#include <yurba/html/js/csp.h>
#include <yurba/html/js/code_cache.h>
#include <yurba/html/js/web_storage.h>
#include <yurba/html/js/idb_store.h>
#include "time_zone.h"
#include <yurba/html/js/jsb.h>
#include "web_audio.h"
#include <yurba/html/js/eme.h>
#include <yurba/html/js/webgl.h>
#include "intl_icu.h"
#include "device_input.h"
#include "platform_version.h"
#include <yurba/html/unicode.h>
#include <yurba/html/html_tag.h>
#include <yurba/html/el_control.h>
#include <yurba/html/el_text.h>
#include <yurba/html/encodings.h>
#include <yurba/html/el_script.h>
#include <yurba/html/el_cdata.h>
#include <yurba/html/el_image.h>
#include <yurba/html/el_link.h>
#include <yurba/html/el_style.h>
#include <yurba/html/el_svg.h>
#include <yurba/html/el_canvas.h>
#include <yurba/html/el_media.h>
#include <yurba/html/el_comment.h>
#include <yurba/html/element_animations.h>
#include <yurba/html/render_item.h>
#include <yurba/html/render_table.h>
#include <yurba/html/render_grid.h>
#include <yurba/html/document_container.h>
#include <yurba/html/media_query.h>
#include <yurba/html/rtc.h>
#include <yurba/html/stylesheet.h>
#include <yurba/html/css_values.h>
#include <yurba/html/css_transform.h>
#include <yurba/html/css_tokenizer.h>
#include <yurba/html/css_parser.h>
#include <yurba/html/css_selector.h>
#include <algorithm>
#include <functional>
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstring>
#include <deque>
#include <map>
#include <mutex>
#include <new>
#include <set>
#include <stdexcept>
#include <thread>
#include <unordered_map>
#include <unordered_set>

#include "js_engine_impl.h"

// dom/*.js, embedded by tools/embed-dom.ps1
extern const unsigned long long yurba_html_js_dom[];
extern const unsigned int yurba_html_js_dom_len;
extern const char yurba_html_js_dom_id[];

namespace
{
	std::string_view dom_js_source()
	{
		return {reinterpret_cast<const char*>(yurba_html_js_dom), yurba_html_js_dom_len};
	}
} // namespace

namespace yurba::html::js
{
	std::vector<std::pair<const void*, uint64_t>> take_unknown_damage_sites()
	{
		std::lock_guard<std::mutex> guard(s_unknown_lock);
		std::vector<std::pair<const void*, uint64_t>> out(s_unknown_sites.begin(), s_unknown_sites.end());

		s_unknown_sites.clear();
		return out;
	}

#define NATIVE(name, length, fn) {name, length, &jsb::new_function<fn>, reinterpret_cast<intptr_t>(&jsb::native_trampoline<fn>)}
#define QUIET_NATIVE(name, length, fn)                                                                                                     \
	{name, length, &jsb::new_function<fn, true>, reinterpret_cast<intptr_t>(&jsb::native_trampoline<fn, true>)}

	// the hooks of a page's own runtime (its frames share it)
	jsb::runtime_hooks engine::impl::page_hooks()
	{
		jsb::runtime_hooks hooks;
		hooks.interrupt = [](void* opaque)
		{
			return static_cast<impl*>(opaque)->interrupt_check(true);
		};
		hooks.promise_rejected = [](void* opaque, const value& promise, const value& reason, bool handled)
		{
			static_cast<impl*>(opaque)->promise_rejected(promise, reason, handled);
		};
		hooks.module_resolve = [](void* opaque, const std::string& base, const std::string& name)
		{
			return static_cast<impl*>(opaque)->module_resolve(base.c_str(), name.c_str());
		};
		hooks.module_source = [](void* opaque, const context& c, const std::string& url, std::string& source)
		{
			return static_cast<impl*>(opaque)->module_source(c, url, source);
		};
		hooks.module_prefetch = [](void* opaque, const std::string& url)
		{
			impl* m = static_cast<impl*>(opaque);

			if(m->csp && !m->csp->allows_script(url, "", "", false, nullptr)) return;
			m->h->prefetch_script(url);
		};
		hooks.document_named = [](void* opaque, const std::string& name, value& out)
		{
			impl* m = static_cast<impl*>(opaque);
			element::ptr el = m->document_named(name);
			if(!el) return false;

			out = m->wrap(el);
			if(el->tag() == _iframe_)
			{
				value w = m->frame_window(out, false);
				if(w.is_object()) out = w;
			}
			return true;
		};
		hooks.document_named_length = [](void* opaque, int length)
		{
			return static_cast<impl*>(opaque)->document_named_length(length);
		};
		hooks.named_property = [](void* opaque, const std::string& name, value& out)
		{
			impl* m = static_cast<impl*>(opaque);
			element::ptr el = m->window_named(name.c_str());
			if(!el) return false;

			out = m->wrap(el);
			const char* tag = el->get_tagName();
			if(tag && (!strcmp(tag, "iframe") || !strcmp(tag, "frame")) && el->get_attr("name") && name == el->get_attr("name"))
			{
				value w = m->frame_window(out, false);
				if(w.is_object()) out = w;
			}
			return true;
		};
		hooks.indexed_property = [](void* opaque, uint32_t index, value& out)
		{
			impl* m = static_cast<impl*>(opaque);
			element::ptr el = m->frame_at(index);
			if(!el) return false;

			out = m->frame_window(m->wrap(el), true);
			return out.is_object();
		};
		hooks.uncaught = [](void* opaque, const value& exc)
		{
			static_cast<impl*>(opaque)->report_exception(exc);
		};
		hooks.wake = [](void* opaque)
		{
			static_cast<impl*>(opaque)->h->wake();
		};
		hooks.time_zone = [](void* opaque)
		{
			return static_cast<impl*>(opaque)->h->time_zone();
		};
		hooks.allow_wasm = [](void* opaque)
		{
			impl* m = static_cast<impl*>(opaque);
			if(m->sandboxed(sb_scripts)) return false;

			std::string message;
			if(!m->csp || m->csp->allows_wasm(&message)) return true;

			if(!message.empty()) m->h->console_message(console_error, message);
			return false;
		};
		return hooks;
	}

	void engine::impl::create_context()
	{
		if(parent_frame)
		{
			rt = parent_frame->rt;
			root_frame = parent_frame->root_frame;
			nodes = parent_frame->nodes;
		}
		else
		{
			// a runtime made ahead while the document downloaded (engine::prepare_runtime); a worker's starts from
			// the snapshot's second context
			if(!worker_self) own_rt = take_prepared_runtime();
			if(!own_rt)
			{
				const bool snap = ensure_snapshot() && (!worker_self || jsb::has_snapshot(1));
				own_rt = std::make_unique<jsb::runtime>(page_hooks(), this, 1024, snap, worker_self ? 1 : 0);
			}

			own_rt->set_opaque(this);
			rt = own_rt.get();

			own_nodes = std::make_unique<jsb::wrapper_class>();
			own_nodes->init(*rt, "Node", {node_finalize, node_links});
			nodes = own_nodes.get();
		}

		v8ctx = rt->new_context(this);

		// a page's first iframes take contexts made now, before its scripts run (bot checks time the iframes they
		// make; a snapshot context takes ~8 ms to deserialize, an iframe ~2 ms in Chrome)
		if(own_rt && !worker_self) own_rt->prewarm_context(k_spare_contexts);
	}

	bool engine::impl::run_dom_js(const context& c)
	{
		return rt->run_builtin(c, dom_js_source(), yurba_html_js_dom_id, "dom.js");
	}

	// dom.js only defines things; setup that reads the document runs here
	void engine::impl::run_doc_init(const context& c)
	{
		value fn = c.get(c.global_object(), "__yhInit");
		if(!c.is_function(fn)) return;

		try_catch tc(c);
		value ret = c.call(fn, value(), 0, nullptr);
		if(ret.is_exception()) report_exception(tc);

		// debugging: YURBA_HTML_JS_INIT_SCRIPT=<file> runs in every document before its scripts, as a page script (CDP's
		// Page.addScriptToEvaluateOnNewDocument in Chrome); for measuring what a page does, e.g. events it gets
		static const std::string init_script = []
		{
			std::string code;
			if(const char* path = getenv("YURBA_HTML_JS_INIT_SCRIPT"))
			{
				if(FILE* f = fopen(path, "rb"))
				{
					char buf[16384];
					size_t n;
					while((n = fread(buf, 1, sizeof buf, f)) > 0)
						code.append(buf, n);
					fclose(f);
				}
			}
			return code;
		}();

		if(!init_script.empty()) rt->run_script(c, init_script, "", false);
	}

	auto engine::impl::native_table(size_t& count) -> const native*
	{
		static const native funcs[] = {
			QUIET_NATIVE("root", 0, n_root),
			NATIVE("setProtos", 1, n_set_protos),
			QUIET_NATIVE("nodeType", 1, n_node_type),
			NATIVE("isNode", 1, n_is_node),
			NATIVE("liveList", 3, n_live_list),
			QUIET_NATIVE("tagName", 1, n_tag_name),
			QUIET_NATIVE("parent", 1, n_parent),
			NATIVE("childNodes", 1, n_child_nodes),
			NATIVE("sibling", 2, n_sibling),
			NATIVE("edgeChild", 2, n_edge_child),
			NATIVE("fastMember", 4, n_fast_member),
			NATIVE("nativeMembers", 0, n_native_members),
			NATIVE("htmlTags", 0, n_html_tags),
			NATIVE("sectionChild", 2, n_section_child),
			NATIVE("data", 1, n_data),
			NATIVE("setData", 2, n_set_data),
			NATIVE("text", 1, n_text),
			NATIVE("setText", 2, n_set_text),
			NATIVE("attrs", 1, n_attrs),
			NATIVE("attrCount", 1, n_attr_count),
			NATIVE("cloneTree", 2, n_clone_tree),
			QUIET_NATIVE("getAttr", 2, n_get_attr),
			NATIVE("setAttr", 3, n_set_attr),
			NATIVE("setAttribute", 3, n_set_attribute),
			NATIVE("customObserved", 2, n_custom_observed),
			NATIVE("qualifiedAttr", 2, n_qualified_attr),
			NATIVE("attrNS", 3, n_attr_ns),
			NATIVE("hasNamespacedAttrs", 1, n_has_namespaced_attrs),
			NATIVE("renameAttr", 3, n_rename_attr),
			NATIVE("removeAttr", 2, n_remove_attr),
			NATIVE("createElement", 1, n_create_element),
			NATIVE("createText", 1, n_create_text),
			NATIVE("createComment", 1, n_create_comment),
			NATIVE("parseHTML", 2, n_parse_html),
			NATIVE("removeChildren", 1, n_remove_children),
			QUIET_NATIVE("setInnerHTML", 2, n_set_inner_html),
			NATIVE("insertBefore", 3, n_insert_before),
			NATIVE("removeChild", 2, n_remove_child),
			QUIET_NATIVE("connected", 1, n_connected),
			NATIVE("sheetPending", 1, n_sheet_pending),
			NATIVE("restartPreload", 1, n_restart_preload),
			NATIVE("queryAll", 3, n_query_all),
			NATIVE("customCandidates", 1, n_custom_candidates),
			NATIVE("insertCustom", 2, n_insert_custom),
			NATIVE("changeClass", 3, n_change_class),
			NATIVE("matches", 2, n_matches),
			NATIVE("closest", 2, n_closest),
			NATIVE("attrChanged", 4, n_attr_changed),
			NATIVE("setPseudoClass", 3, n_set_pseudo_class),
			NATIVE("namedObject", 0, n_named_object),
			NATIVE("setBackdrop", 2, n_set_backdrop),
			NATIVE("styleChanged", 4, n_style_changed),
			QUIET_NATIVE("setStyleAttr", 5, n_set_style_attr),
			NATIVE("addStyleSheet", 3, n_add_stylesheet),
			NATIVE("shadowHost", 2, n_shadow_host),
			NATIVE("treeHost", 1, n_tree_host),
			NATIVE("shadowMark", 3, n_shadow_mark),
			NATIVE("shadowAppend", 3, n_shadow_append),
			NATIVE("activateStyles", 1, n_activate_styles),
			NATIVE("takeStyleLoads", 1, n_take_style_loads),
			NATIVE("newStyleSheet", 0, n_new_stylesheet),
			NATIVE("sheetsLike", 2, n_sheets_like),
			NATIVE("adoptAgain", 3, n_adopt_again),
			NATIVE("characterSet", 0, n_character_set),
			NATIVE("compatMode", 1, n_compat_mode),
			NATIVE("doctype", 1, n_doctype),
			NATIVE("startAgain", 1, n_start_again),
			NATIVE("removeStyleSheet", 1, n_remove_stylesheet),
			NATIVE("styleSheetId", 2, n_style_sheet_id),
			NATIVE("sheetText", 1, n_sheet_text),
			NATIVE("sheetReplace", 2, n_sheet_replace),
			NATIVE("cssAnimations", 2, n_css_animations),
			NATIVE("cssAnimationControl", 6, n_css_animation_control),
			NATIVE("cssTransitionEnds", 3, n_css_transition_ends),
			NATIVE("waSet", 3, n_wa_set),
			NATIVE("waProgress", 3, n_wa_progress),
			NATIVE("waDrop", 2, n_wa_drop),
			NATIVE("waEase", 2, n_wa_ease),
			NATIVE("testInput", 6, n_test_input),
			NATIVE("popoverInvoker", 2, n_popover_invoker),
			NATIVE("customProps", 1, n_custom_props),
			NATIVE("treeScope", 1, n_tree_scope),
			NATIVE("slottedIn", 1, n_slotted_in),
			NATIVE("rect", 1, n_rect),
			NATIVE("svgShape", 2, n_svg_shape),
			NATIVE("imageSize", 1, n_image_size),
			NATIVE("imageCurrent", 1, n_image_current),
			NATIVE("clientRects", 1, n_client_rects),
			NATIVE("scrollInfo", 1, n_scroll_info),
			NATIVE("scrollShift", 2, n_scroll_shift),
			NATIVE("boxSizes", 1, n_box_sizes),
			NATIVE("scrollElement", 3, n_scroll_element),
			NATIVE("domGeneration", 0, n_dom_generation),
			NATIVE("childGeneration", 0, n_child_generation),
			NATIVE("imgGeneration", 0, n_img_generation),
			NATIVE("images", 0, n_images),
			NATIVE("imageSources", 0, n_image_sources),
			NATIVE("topLayer", 2, n_top_layer),
			QUIET_NATIVE("byId", 1, n_by_id),
			QUIET_NATIVE("selectId", 1, n_select_id),
			NATIVE("hasElementChild", 1, n_has_element_child),
			NATIVE("styleGenerations", 0, n_style_generations),
			NATIVE("baseHref", 0, n_base_href),
			NATIVE("canvasCreate", 3, n_canvas_create),
			NATIVE("glCreate", 4, n_gl_create),
			NATIVE("glResize", 3, n_gl_resize),
			NATIVE("glDestroy", 1, n_gl_destroy),
			NATIVE("gl", 2, n_gl),
			NATIVE("glError", 1, n_gl_error),
			NATIVE("glSynth", 2, n_gl_synth),
			NATIVE("glExt", 2, n_gl_ext),
			NATIVE("glExts", 1, n_gl_exts),
			NATIVE("glBindFb", 3, n_gl_bind_fb),
			NATIVE("glObj", 4, n_gl_obj),
			NATIVE("glShaderSource", 3, n_gl_shader_source),
			NATIVE("glLog", 3, n_gl_log),
			NATIVE("glLoc", 4, n_gl_loc),
			NATIVE("glBindAttrib", 4, n_gl_bind_attrib),
			NATIVE("glActive", 4, n_gl_active),
			NATIVE("glGet", 4, n_gl_get),
			NATIVE("glGetStr", 2, n_gl_get_str),
			NATIVE("glGetv", 8, n_gl_getv),
			NATIVE("glBufferData", 6, n_gl_buffer_data),
			NATIVE("glBufferSubData", 6, n_gl_buffer_sub_data),
			NATIVE("glGetBufferSubData", 6, n_gl_get_buffer_sub_data),
			NATIVE("glTex", 7, n_gl_tex),
			NATIVE("glReadPixels", 9, n_gl_read_pixels),
			NATIVE("glUniformv", 7, n_gl_uniformv),
			NATIVE("glEnums", 8, n_gl_enums),
			NATIVE("glClearBufferv", 6, n_gl_clear_bufferv),
			NATIVE("glStrings", 5, n_gl_strings),
			NATIVE("glActiveUniforms", 4, n_gl_active_uniforms),
			NATIVE("glSync", 5, n_gl_sync),
			NATIVE("glPrecision", 3, n_gl_precision),
			NATIVE("glAttached", 2, n_gl_attached),
			NATIVE("glMultiDraw", 8, n_gl_multi_draw),
			NATIVE("glFlush", 1, n_gl_flush),
			NATIVE("canvasOp", 5, guarded<n_canvas_op>),
			NATIVE("canvasFlush", 2, n_canvas_flush),
			NATIVE("canvasQuery", 5, n_canvas_query),
			NATIVE("canvasRead", 5, guarded<n_canvas_read>),
			NATIVE("canvasTainted", 1, n_canvas_tainted),
			NATIVE("canvasTaint", 1, n_canvas_taint),
			NATIVE("canvasPlace", 0, n_canvas_place),
			NATIVE("canvasImageClean", 1, n_canvas_image_clean),
			NATIVE("canvasWrite", 6, n_canvas_write),
			NATIVE("canvasTextWidth", 2, n_canvas_text_width),
			NATIVE("fullscreen", 1, n_fullscreen),
			NATIVE("waCreate", 4, n_wa_create),
			NATIVE("waCall", 10, guarded<n_wa_call>),
			NATIVE("waDecode", 2, guarded<n_wa_decode>),
			NATIVE("waBiquadResponse", 9, n_wa_biquad_response),
			NATIVE("fullscreenAllowed", 0, n_fullscreen_allowed),
			NATIVE("wheelListen", 3, n_wheel_listen),
			NATIVE("frameFullscreenExit", 1, n_frame_fullscreen_exit),
			NATIVE("screen", 0, n_screen),
			NATIVE("windowRect", 0, n_window_rect),
			NATIVE("permissionsPolicy", 0, n_permissions_policy),
			NATIVE("chooseFiles", 4, n_choose_files),
			NATIVE("chooseColor", 2, n_choose_color),
			NATIVE("captureEnable", 2, n_capture_enable),
			NATIVE("speechVoices", 0, n_speech_voices),
			NATIVE("speechSpeak", 7, n_speech_speak),
			NATIVE("speechControl", 1, n_speech_control),
			NATIVE("canvasEncode", 3, n_canvas_encode),
			NATIVE("canvasDetached", 2, n_canvas_detached),
			NATIVE("canvasDecode", 2, n_canvas_decode),
			NATIVE("canvasFree", 1, n_canvas_free),
			NATIVE("bcOpen", 1, n_bc_open),
			NATIVE("bcPost", 2, guarded<n_bc_post>),
			NATIVE("bcClose", 1, n_bc_close),
			NATIVE("lockAcquire", 4, guarded<n_lock_acquire>),
			NATIVE("lockRelease", 1, n_lock_release),
			NATIVE("lockQuery", 0, guarded<n_lock_query>),
			NATIVE("fileRead", 1, guarded<n_file_read>),
			NATIVE("dragBegin", 0, n_drag_begin),
			NATIVE("print", 0, n_print),
			NATIVE("navigateForm", 6, guarded<n_navigate_form>),
			NATIVE("selGet", 0, n_sel_get),
			NATIVE("selSet", 4, n_sel_set),
			NATIVE("caretRect", 2, n_caret_rect),
			NATIVE("caretFromPoint", 3, n_caret_from_point),
			NATIVE("rangeRects", 4, n_range_rects),
			NATIVE("editingHost", 1, n_editing_host),
			NATIVE("designMode", 1, n_design_mode),
			NATIVE("clipboardRead", 0, n_clipboard_read),
			NATIVE("clipboardPaste", 0, n_clipboard_paste),
			NATIVE("clipboardWrite", 2, n_clipboard_write),
			NATIVE("requestPermission", 2, n_request_permission),
			NATIVE("captureDevices", 0, n_capture_devices),
			NATIVE("captureOpen", 6, n_capture_open),
			NATIVE("requestDisplay", 3, n_request_display),
			NATIVE("pipOpen", 1, n_pip_open),
			NATIVE("pipClose", 2, n_pip_close),
			NATIVE("pipState", 1, n_pip_state),
			NATIVE("captureStop", 1, n_capture_stop),
			NATIVE("captureClone", 1, n_capture_clone),
			NATIVE("captureInfo", 1, n_capture_info),
			NATIVE("captureLevel", 1, n_capture_level),
			NATIVE("captureCanvas", 2, n_capture_canvas),
			NATIVE("canvasFrame", 4, n_canvas_frame),
			NATIVE("rtcAvailable", 0, n_rtc_available),
			NATIVE("rtcCreate", 1, n_rtc_create),
			NATIVE("rtcCall", 4, n_rtc_call),
			NATIVE("rtcQuery", 3, n_rtc_query),
			NATIVE("rtcTrack", 4, n_rtc_track),
			NATIVE("rtcReceiver", 2, n_rtc_receiver),
			NATIVE("rtcNegotiation", 2, n_rtc_negotiation),
			NATIVE("rtcChannel", 2, n_rtc_channel),
			NATIVE("rtcSend", 4, n_rtc_send),
			NATIVE("rtcCloseChannel", 2, n_rtc_close_channel),
			NATIVE("rtcFrame", 5, n_rtc_frame),
			NATIVE("rtcClose", 1, n_rtc_close),
			NATIVE("rtcCaps", 2, n_rtc_caps),
			NATIVE("rtcCert", 1, n_rtc_cert),
			NATIVE("mediaStream", 3, n_media_stream),
			NATIVE("waStream", 3, n_wa_stream),
			NATIVE("waStreamDest", 3, n_wa_stream_dest),
			NATIVE("waMedia", 3, n_wa_media),
			NATIVE("waWorklet", 1, n_wa_worklet),
			NATIVE("waParam", 6, n_wa_param),
			NATIVE("waOutputs", 3, n_wa_outputs),
			NATIVE("recorderSupported", 1, n_recorder_supported),
			NATIVE("vfFromCanvas", 3, n_vf_from_canvas),
			NATIVE("vfFromBytes", 4, n_vf_from_bytes),
			NATIVE("vfFromTrack", 2, n_vf_from_track),
			NATIVE("vfClone", 1, n_vf_clone),
			NATIVE("vfCrop", 5, n_vf_crop),
			NATIVE("vfClose", 1, n_vf_close),
			NATIVE("vfInfo", 1, n_vf_info),
			NATIVE("vfRead", 6, n_vf_read),
			NATIVE("vfCanvas", 1, n_vf_canvas),
			NATIVE("vcSupported", 4, n_vc_supported),
			NATIVE("vcCreate", 7, n_vc_create),
			NATIVE("vcEncode", 4, n_vc_encode),
			NATIVE("vcDecode", 4, n_vc_decode),
			NATIVE("vcFlush", 2, n_vc_flush),
			NATIVE("vcClose", 1, n_vc_close),
			NATIVE("canvasLink", 3, n_canvas_link),
			NATIVE("canvasCommit", 4, n_canvas_commit),
			NATIVE("canvasHandle", 1, n_canvas_handle),
			NATIVE("recorderCreate", 5, n_recorder_create),
			NATIVE("recorderCall", 2, n_recorder_call),
			NATIVE("mediaCreate", 1, n_media_create),
			NATIVE("mediaLoad", 4, guarded<n_media_load>),
			NATIVE("mediaAttach", 1, n_media_attach),
			NATIVE("mediaUnload", 1, n_media_unload),
			NATIVE("mediaCall", 4, n_media_call),
			NATIVE("mediaStatus", 1, n_media_status),
			NATIVE("mediaCanPlay", 2, n_media_can_play),
			NATIVE("mseAdd", 2, n_mse_add),
			NATIVE("mseCall", 5, n_mse_call),
			NATIVE("mseAppend", 5, guarded<n_mse_append>),
			NATIVE("mseBuffered", 2, n_mse_buffered),
			NATIVE("emeAppend", 6, guarded<n_eme_append>),
			NATIVE("emeKeys", 2, n_eme_keys),
			NATIVE("emeAbort", 2, n_eme_abort),
			QUIET_NATIVE("fieldValue", 1, n_field_value),
			QUIET_NATIVE("setFieldValue", 2, n_set_field_value),
			QUIET_NATIVE("setTextValue", 2, n_set_text_value),
			NATIVE("fieldSelection", 1, n_field_selection),
			NATIVE("setFieldSelection", 3, n_set_field_selection),
			NATIVE("fieldHistory", 2, n_field_history),
			NATIVE("fieldInsert", 3, n_field_insert),
			NATIVE("focus", 1, n_focus),
			NATIVE("focusWindow", 0, n_focus_window),
			NATIVE("hasFocus", 0, n_has_focus),
			NATIVE("canFocus", 1, n_can_focus),
			NATIVE("blurRemoved", 1, n_blur_removed),
			NATIVE("hasBox", 1, n_has_box),
			NATIVE("pseudoNode", 2, n_pseudo_node),
			NATIVE("calcSizeText", 2, n_calc_size_text),
			NATIVE("activate", 1, n_activate),
			QUIET_NATIVE("activeElement", 0, n_active_element),
			NATIVE("submitForm", 2, n_submit_form),
			NATIVE("resetForm", 1, n_reset_form),
			QUIET_NATIVE("isChecked", 1, n_is_checked),
			QUIET_NATIVE("setChecked", 2, n_set_checked),
			NATIVE("selectedIndex", 1, n_selected_index),
			NATIVE("selectAt", 2, n_select_at),
			NATIVE("cookies", 0, n_cookies),
			NATIVE("selectionText", 0, n_selection_text),
			NATIVE("setCookie", 1, n_set_cookie),
			NATIVE("computedStyle", 2, n_computed_style),
			NATIVE("elementFromPoint", 4, n_element_from_point),
			NATIVE("matchMedia", 1, n_match_media),
			QUIET_NATIVE("supports", 1, n_supports),
			NATIVE("registerProperty", 4, n_register_property),
			NATIVE("ensureLayout", 0, n_ensure_layout),
			NATIVE("viewport", 0, n_viewport),
			NATIVE("innerSize", 1, n_inner_size),
			NATIVE("innerHTML", 2, n_inner_html),
			NATIVE("nodeTypeOf", 1, n_node_type_of),
			NATIVE("dataKinds", 0, n_data_kinds),
			NATIVE("treeWatch", 2, n_tree_watch),
			NATIVE("scrollTo", 2, n_scroll_to),
			NATIVE("viewTransition", 2, n_view_transition),
			NATIVE("permission", 2, n_permission),
			NATIVE("notify", 4, n_notify),
			NATIVE("geolocation", 2, n_geolocation),
			NATIVE("webauthn", 3, n_webauthn),
			NATIVE("log", 3, n_log),
			NATIVE("dtNodeId", 1, n_dt_node_id),
			NATIVE("dtNode", 1, n_dt_node),
			NATIVE("dtEval", 2, n_dt_eval),
			NATIVE("dtCompiles", 1, n_dt_compiles),
			NATIVE("isProxy", 1, n_is_proxy),
			NATIVE("controlCommit", 1, n_control_commit),
			NATIVE("isError", 1, n_is_error),
			NATIVE("storage", 4, n_storage),
			NATIVE("idb", 4, n_idb),
			NATIVE("tzCanonical", 1, n_tz_canonical),
			NATIVE("tzOffset", 2, n_tz_offset),
			NATIVE("tzName", 4, n_tz_name),
			NATIVE("dtPromise", 1, n_dt_promise),
			NATIVE("dtEvent", 1, n_dt_event),
			NATIVE("dtSend", 1, n_dt_send),
			NATIVE("dtCommand", 2, n_dt_command),
			NATIVE("embedded", 0, n_embedded),
			NATIVE("embedSend", 2, n_embed_send),
			NATIVE("embedRequest", 2, n_embed_request),
			NATIVE("alert", 1, n_alert),
			NATIVE("confirm", 1, n_confirm),
			NATIVE("prompt", 2, n_prompt),
			NATIVE("openWindow", 1, n_open_window),
			NATIVE("windowOp", 4, n_window_op),
			NATIVE("windowOpener", 0, n_window_opener),
			NATIVE("openerOp", 3, n_opener_op),
			NATIVE("closeWindow", 0, n_close_window),
			NATIVE("navigate", 1, n_navigate),
			NATIVE("download", 2, n_download),
			NATIVE("setUrl", 1, n_set_url),
			NATIVE("historyEntry", 1, n_history_entry),
			NATIVE("historyStep", 2, n_history_step),
			NATIVE("historyCounts", 0, n_history_counts),
			NATIVE("resourceTimings", 0, n_resource_timings),
			NATIVE("encodingName", 1, n_encoding_name),
			NATIVE("decodeText", 2, n_decode_text),
			NATIVE("sandbox", 0, n_sandbox),
			NATIVE("devtoolsActive", 0, n_devtools_active),
			NATIVE("setTitle", 1, n_set_title),
			QUIET_NATIVE("now", 0, n_now),
			NATIVE("userAgent", 0, n_user_agent),
			NATIVE("chromeFullVersion", 0, n_chrome_full_version),
			NATIVE("acceptLanguage", 0, n_accept_language),
			NATIVE("pdfViewer", 0, n_pdf_viewer),
			NATIVE("platformVersion", 0, n_platform_version),
			NATIVE("timeZone", 0, n_time_zone),
			NATIVE("frameWindow", 1, n_frame_window),
			NATIVE("frameExists", 1, n_frame_exists),
			NATIVE("callerWindow", 0, n_caller_window),
			NATIVE("frameParent", 1, n_frame_parent),
			NATIVE("frameNamed", 1, n_frame_named),
			NATIVE("frameOwner", 1, n_frame_owner),
			NATIVE("navigateTop", 1, n_navigate_top),
			NATIVE("ancestorOrigins", 0, n_ancestor_origins),
			NATIVE("frameName", 0, n_frame_name),
			NATIVE("functionToString", 0, n_function_to_string),
			NATIVE("setFunctionName", 2, n_set_function_name),
			NATIVE("markNative", 1, n_mark_native),
			NATIVE("privateSymbol", 2, n_private_symbol),
			NATIVE("eventPath", 1, n_event_path),
			QUIET_NATIVE("eventRoute", 4, n_event_route),
			QUIET_NATIVE("routePath", 1, n_route_path),
			QUIET_NATIVE("eventType", 1, n_event_type),
			QUIET_NATIVE("hears", 4, n_hears),
			NATIVE("click", 3, n_click),
			QUIET_NATIVE("clickEnd", 1, n_click_end),
			NATIVE("heard", 2, n_heard),
			NATIVE("controlAbove", 1, n_control_above),
			QUIET_NATIVE("clickAt", 1, n_click_at),
			QUIET_NATIVE("defineGetter", 3, n_define_getter),
			NATIVE("btoa", 1, n_btoa),
			NATIVE("atob", 1, n_atob),
			NATIVE("urlParse", 2, n_url_parse),
			NATIVE("urlSet", 3, n_url_set),
			NATIVE("calledByPage", 0, n_called_by_page),
			NATIVE("keepBuiltinToString", 1, n_keep_builtin_to_string),
			NATIVE("memoryInfo", 0, n_memory_info),
			NATIVE("bluetoothAvailable", 0, n_bluetooth_available),
			NATIVE("isFrame", 0, n_is_frame),
			NATIVE("frameElement", 0, n_frame_element),
			NATIVE("loadFired", 0, n_load_fired),
			NATIVE("framePost", 4, guarded<n_frame_post>),
			NATIVE("portSend", 3, guarded<n_port_send>),
			NATIVE("wakeLock", 1, n_wake_lock),
			NATIVE("hardwareConcurrency", 0, n_hardware_concurrency),
			NATIVE("url", 0, n_url),
			NATIVE("pageOrigin", 0, n_page_origin),
			NATIVE("referrer", 0, n_referrer),
			NATIVE("documentBytes", 0, n_document_bytes),
			NATIVE("fetch", 5, guarded<n_fetch>),
			NATIVE("fetchStart", 5, guarded<n_fetch_start>),
			NATIVE("csp", 5, n_csp),
			NATIVE("fetchCancel", 1, n_fetch_cancel),
			NATIVE("wsOpen", 2, n_ws_open),
			NATIVE("wsSend", 2, guarded<n_ws_send>),
			NATIVE("wsClose", 3, n_ws_close),
			NATIVE("workerStart", 4, n_worker_start),
			NATIVE("workerPost", 2, guarded<n_worker_post>),
			NATIVE("workerTerminate", 1, n_worker_terminate),
			NATIVE("workerPostToParent", 1, guarded<n_worker_post_parent>),
			NATIVE("workerClose", 0, n_worker_close),
			NATIVE("workerError", 3, n_worker_error),
			NATIVE("serialize", 1, n_serialize),
			NATIVE("deserialize", 1, guarded<n_deserialize>),
			NATIVE("utf8Encode", 1, guarded<n_utf8_encode>),
			NATIVE("normalize", 2, guarded<n_normalize>),
			NATIVE("utf8Decode", 3, guarded<n_utf8_decode>),
			NATIVE("evalScript", 5, n_eval_script),
			NATIVE("scriptPosition", 1, n_script_position),
			NATIVE("codeLike", 2, guarded<n_code_like>),
			NATIVE("compileFunction", 4, guarded<n_compile_function>),
			NATIVE("microtaskCheckpoint", 0, n_microtask_checkpoint),
			NATIVE("outermostTask", 0, n_outermost_task),
			NATIVE("importMap", 1, n_import_map),
			QUIET_NATIVE("setTimer", 3, n_set_timer),
			NATIVE("setTask", 3, n_set_task),
			QUIET_NATIVE("queueTask", 1, n_queue_task),
			QUIET_NATIVE("clearTimer", 1, n_clear_timer),
			NATIVE("raf", 1, n_raf),
			NATIVE("observing", 0, n_observing),
			NATIVE("ioGeometry", 3, n_io_geometry),
			NATIVE("cancelRaf", 1, n_cancel_raf),
			NATIVE("framesPending", 0, n_frames_pending),
			NATIVE("loadsFrames", 0, n_loads_frames),
			NATIVE("gpuAdapter", 0, n_gpu_adapter),
			NATIVE("gc", 0, n_gc),
			NATIVE("memory", 0, n_memory),
			NATIVE("undetectable", 1, n_undetectable),
			NATIVE("zCreate", 2, n_z_create),
			NATIVE("zPush", 3, guarded<n_z_push>),
			NATIVE("zFree", 1, n_z_free),
			NATIVE("icuName", 5, n_icu_name),
			NATIVE("icuLikely", 2, n_icu_likely),
			NATIVE("icuValues", 2, n_icu_values),
			NATIVE("icuWeek", 1, n_icu_week),
			NATIVE("icuRtl", 1, n_icu_rtl),
			NATIVE("icuBreaks", 3, guarded<n_icu_breaks>),
			NATIVE("icuNumber", 3, n_icu_number),
			NATIVE("icuList", 4, n_icu_list),
			NATIVE("icuSupported", 1, n_icu_supported),
			NATIVE("icuNumberFormatter", 3, n_icu_number_formatter),
			NATIVE("icuFormatNumber", 4, n_icu_format_number),
			NATIVE("icuFormatNumberRange", 6, n_icu_format_number_range),
			NATIVE("icuPlural", 5, n_icu_plural),
			NATIVE("icuPluralCategories", 2, n_icu_plural_categories),
			NATIVE("icuCurrencyDigits", 1, n_icu_currency_digits),
			NATIVE("icuDatePattern", 2, n_icu_date_pattern),
			NATIVE("icuDateStylePattern", 3, n_icu_date_style_pattern),
			NATIVE("icuDateSkeleton", 1, n_icu_date_skeleton),
			NATIVE("icuDateFormatter", 3, n_icu_date_formatter),
			NATIVE("icuFormatDate", 3, n_icu_format_date),
			NATIVE("icuIntervalFormatter", 3, n_icu_interval_formatter),
			NATIVE("icuFormatDateRange", 4, n_icu_format_date_range),
			NATIVE("icuRelative", 6, n_icu_relative),
			NATIVE("icuListParts", 5, n_icu_list_parts),
			NATIVE("icuCollator", 6, n_icu_collator),
			NATIVE("icuCompare", 3, n_icu_compare),
			NATIVE("icuCollatorInfo", 1, n_icu_collator_info),
			NATIVE("icuCase", 3, n_icu_case),
			NATIVE("keyboardLayout", 0, n_keyboard_layout),
			NATIVE("gamepads", 0, n_gamepads),
			NATIVE("gamepadRumble", 3, n_gamepad_rumble),
			NATIVE("fontFaces", 0, n_font_faces),
			NATIVE("fontState", 1, n_font_state),
			NATIVE("fontInstalled", 1, n_font_installed),
			NATIVE("fontData", 2, n_font_data),
		};
		count = sizeof(funcs) / sizeof(funcs[0]);
		return funcs;
	}

	value engine::impl::make_natives(const context& c)
	{
		value lh = c.object();

		size_t n = 0;
		const native* funcs = native_table(n);

		for(size_t i = 0; i < n; i++)
			c.set(lh, funcs[i].name, funcs[i].make(c, funcs[i].name, funcs[i].length));

		register_crypto_natives(c, lh);
		return lh;
	}

	// a context after dom.js, before __yhInit
	bool engine::impl::setup_snapshot(const context& c)
	{
		c.set(c.global_object(), "__yh", make_natives(c));
		return jsb::run_plain(c, dom_js_source(), "dom.js");
	}

	bool engine::impl::setup_worker_snapshot(const context& c)
	{
		c.set(c.global_object(), "__yh", make_natives(c));
		c.set(c.global_object(), "__yhWorker", value::boolean(true));
		return jsb::run_plain(c, dom_js_source(), "dom.js");
	}

	// The snapshot has a page's context and a worker's (dom.js took 150-250 ms on each worker's start, youtube.com's
	// service worker): ~600 ms to make, once per build (code cache). YURBA_HTML_SNAPSHOT=0 turns it off,
	// YURBA_HTML_JS_NO_WORKER_SNAPSHOT=1 leaves the workers' context out.
	bool engine::impl::ensure_snapshot()
	{
		static const bool enabled = []
		{
			const char* v = getenv("YURBA_HTML_SNAPSHOT");
			return !(v && v[0] == '0');
		}();

		if(!enabled) return false;
		if(jsb::has_snapshot()) return true;

		std::vector<intptr_t> refs;
		size_t n = 0;
		const native* funcs = native_table(n);
		for(size_t i = 0; i < n; i++)
			refs.push_back(funcs[i].ref);

		// the native DOM members' callbacks (30-fast.js puts them on the prototypes while the snapshot is made)
		size_t fast_n = 0;
		const native_member* fast = native_members(fast_n);
		for(size_t i = 0; i < fast_n; i++)
			refs.push_back(reinterpret_cast<intptr_t>(fast[i].callback));

		crypto_native_refs(refs);
		static const bool workers = !getenv("YURBA_HTML_JS_NO_WORKER_SNAPSHOT");

		auto t0 = std::chrono::steady_clock::now();
		bool ok =
			jsb::build_snapshot(refs, setup_snapshot, dom_js_source(), yurba_html_js_dom_id, workers ? setup_worker_snapshot : nullptr);

		if(const char* log = getenv("YURBA_HTML_JS_INITLOG"))
		{
			if(FILE* f = fopen(log, "a"))
			{
				fprintf(f, "snapshot %s%s: %.2f ms\n", ok ? "made" : "failed", jsb::has_snapshot(1) ? " (and the workers')" : "",
				        std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count());
				fclose(f);
			}
		}

		return ok;
	}

	auto engine::impl::the_prepared() -> prepared_runtime&
	{
		static prepared_runtime* p = new prepared_runtime; // its runtime isn't destroyed after V8 at exit
		return *p;
	}

	void engine::impl::prepare_runtime_ahead()
	{
		static const bool enabled = []
		{
			const char* v = getenv("YURBA_HTML_JS_PREPARE_RUNTIME");
			return !(v && v[0] == '0');
		}();
		if(!enabled) return;

		auto& p = the_prepared();
		{
			std::lock_guard<std::mutex> guard(p.lock);
			if(p.making) return;
			if(p.ready && std::chrono::steady_clock::now() - p.made < std::chrono::seconds(30)) return;
			p.ready.reset();
			p.making = true;
		}

		std::thread(
			[]
			{
				std::unique_ptr<jsb::runtime> rt;
				if(ensure_snapshot())
				{
					rt = std::make_unique<jsb::runtime>(page_hooks(), nullptr, 1024, true);
					// the page's own context and its spares
					rt->prewarm_context(k_spare_contexts + 1);
				}

				auto& p = the_prepared();
				std::lock_guard<std::mutex> guard(p.lock);

				p.ready = std::move(rt);
				p.made = std::chrono::steady_clock::now();
				p.making = false;
				p.cv.notify_all();
			})
			.detach();
	}

	void engine::impl::trim_prepared()
	{
		auto& p = the_prepared();
		std::unique_ptr<jsb::runtime> old;
		{
			std::lock_guard<std::mutex> guard(p.lock);
			if(p.ready && std::chrono::steady_clock::now() - p.made > std::chrono::seconds(30)) old = std::move(p.ready);
		}

		// not on the caller's thread (the network's housekeeping)
		if(old) std::thread([rt = std::move(old)]() mutable { rt.reset(); }).detach();
	}

	void engine::impl::finish_prepared()
	{
		auto& p = the_prepared();
		std::unique_lock<std::mutex> guard(p.lock);
		p.cv.wait_for(guard, std::chrono::seconds(5), [&] { return !p.making; });
	}

	// one being made is waited for: making another at the same time would only be slower
	std::unique_ptr<jsb::runtime> engine::impl::take_prepared_runtime()
	{
		auto& p = the_prepared();
		std::unique_lock<std::mutex> guard(p.lock);

		p.cv.wait_for(guard, std::chrono::milliseconds(500), [&] { return !p.making; });

		if(p.making || !p.ready || std::chrono::steady_clock::now() - p.made > std::chrono::seconds(30)) return nullptr;
		return std::move(p.ready);
	}

	void engine::impl::init()
	{
		auto init_t0 = std::chrono::steady_clock::now();
		create_context();

		auto sc = enter();
		context c = cx();
		value global = c.global_object();

		const bool snap = rt->from_snapshot() && c.get(global, "__yh").is_object();
		if(!snap)
		{
			c.set(global, "__yh", make_natives(c));
			if(worker_self) c.set(global, "__yhWorker", value::boolean(true));
		}

		begin_task();
		{
			// YURBA_HTML_JS_INITLOG=<file>: dom.js time per engine
			static const char* init_log = getenv("YURBA_HTML_JS_INITLOG");
			auto t0 = init_t0;
			try_catch tc(c);

			if(snap)
				run_doc_init(c);
			else if(!run_dom_js(c))
				report_exception(tc);
			else
				run_doc_init(c);

			if(init_log)
			{
				if(FILE* f = fopen(init_log, "a"))
				{
					fprintf(f, "dom.js %s%s: %.2f ms\n", parent_frame ? "frame" : "page", snap ? " (snapshot)" : "",
					        std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count());
					fclose(f);
				}
			}
		}

		dispatch_fn.reset(c, c.get(global, "__yhDispatch"));
		hook_fn.reset(c, c.get(global, "__yhHook"));
		fast_fallbacks.reset(c, c.get(global, "__yhFastFallbacks"));
		list_parts.reset(c, c.get(global, "__yhLists"));
		custom_changed.reset(c, c.get(global, "__yhCustomChanged"));
		{
			value d = c.get(global, "document");
			if(d.is_object()) document_obj.reset(c, d);
		}
		frame_window_fn.reset(c, c.get(global, "__yhFrameWindow"));

		// Remove every __yh* global, so page scripts can't reach the natives and bypass the DOM API's checks.
		{
			std::vector<std::string> keys;
			if(c.own_keys(global, keys, false))
			{
				for(const auto& key : keys)
				{
					if(key.starts_with("__yh")) c.del(global, key.c_str());
				}
			}
		}

		rt->install_named_properties(c);

		// keeps connected elements' wrappers alive
		if(doc->root()) root_wrapper.reset(c, wrap(doc->root()));

		end_task();
	}

	void engine::impl::free_values()
	{
		rejections.clear();

		for(auto& t : timers)
			free_timer(t);
		timers.clear();
		rafs.clear();
		protos.clear();

		// V8 handles: release while the isolate is alive
		proto_ctors.clear();
		last_ctor = nullptr;
		ctor_by_proto.clear();
		list_templates = {};

		dispatch_fn.reset();
		hook_fn.reset();
		canvas_batch.reset();
		canvas_texts.reset();
		fast_fallbacks.reset();
		list_parts.reset();
		custom_changed.reset();
		document_obj.reset();
		attr_strings.clear();
		forget_query_texts();
		frame_window_fn.reset();
		root_wrapper.reset();
	}

	// a page may load a whole application in a new frame again and again
	void engine::impl::let_go()
	{
		root_frame->dom_frame_left = true;

		// made again if a script still makes nodes there
		proto_ctors.clear();
		last_ctor = nullptr;
		last_ctor_key = -100;
		ctor_by_proto.clear();
		list_templates = {};
		attr_strings.clear();
		forget_query_texts();

		std::vector<global*> values = {&dispatch_fn,  &hook_fn,         &fast_fallbacks, &list_parts,   &custom_changed,
		                               &document_obj, &frame_window_fn, &root_wrapper,   &canvas_batch, &canvas_texts};
		for(auto& [tag, proto] : protos)
			values.push_back(&proto);

		rt->let_go(v8ctx, values, &root_frame->frames_collected);
	}

	// a part of V8's work between two tasks of the page
	static constexpr double k_collect_ms = 5;
	// a page that never has that much time to spare gives it this often
	static constexpr double k_collect_wait_ms = 32;
	// nothing due for this long: a good time to collect
	static constexpr double k_pause_ms = 50;

	static double ms_since(std::chrono::steady_clock::time_point time)
	{
		return std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - time).count();
	}

	bool engine::impl::may_collect(bool more) const
	{
		if(ms_since(collected) >= k_collect_wait_ms) return true;
		if(more) return false;

		const double due = next_tree_timer_due();
		return due < 0 || due - now() >= k_collect_ms;
	}

	void engine::impl::collect_garbage(double budget_ms)
	{
		const bool ran = rt->pump(budget_ms);
		free_collected_frames();
		collected = std::chrono::steady_clock::now();
		if(!ran) return;

		// promises V8's tasks settled
		begin_task();
		end_task();
	}

	void engine::impl::free_collected_frames()
	{
		if(!frames_collected) return;

		frames_collected = false;

		auto scope = enter();
		for(auto& d : dead_frames)
		{
			if(d->alive() || !d->rt) continue;

			// tasks under way may still point at the rest
			d->free_frame_context();
			d->query_cache.clear();
			d->class_lists.clear();
			d->selectors.clear();
			d->named_index.clear();
			d->named_pending.clear();
			d->attr_indexes.clear();
			d->attr_pending.clear();
			d->id_index.clear();
			d->doc.reset();
		}
	}

	// the context stays while scripts hold it: other frames may have its objects
	void engine::impl::retire()
	{
		static struct removed_host : host
		{
				fetch_response fetch(const fetch_request&) override
				{
					fetch_response r;
					r.error = "the frame was removed";
					return r;
				}

				void console_message(console_level, const std::string&) override {}

				void navigate(const std::string&) override {}

				void schedule(double) override {}

				void content_changed(bool) override {}

				// the default jar would be shared across tab threads
				std::string get_cookies(const std::string&) override { return {}; }

				void set_cookie(const std::string&, const std::string&) override {}
		} removed;

		close_network();

		rejections.clear();
		for(auto& t : timers)
			free_timer(t);
		timers.clear();
		rafs.clear();

		if(parent_frame && !detached)
		{
			auto& v = parent_frame->child_frames;
			std::erase(v, this);
		}

		// dead frames stay until the root goes, so root_frame is still there
		detached = true;
		h = &removed;
	}

	void engine::impl::free_frame_context()
	{
		for(auto* c : child_frames)
		{
			c->detached = true;
			c->free_frame_context();
		}

		if(alive())
		{
			free_values();
			v8ctx.Reset();
		}

		// The runtime is about to go; a frame engine still alive must not enter it.
		rt = nullptr;
		nodes = nullptr;
	}

	void engine::impl::shutdown()
	{
		if(!alive()) return; // a frame whose runtime went first

		if(root_frame == this)
		{
			auto frames = child_frames; // retire() removes them from the list
			for(auto* c : frames)
			{
				c->retire();
				c->free_frame_context();
			}

			child_frames.clear();
			for(auto& d : dead_frames)
				d->free_frame_context();
			dead_frames.clear();
		}

		close_network();
		free_values();
		v8ctx.Reset();

		// the wrapper class holds an isolate template, so it goes first
		if(root_frame == this && own_rt)
		{
			{
				v8::Locker lock(own_rt->isolate());
				if(dom_gc_hook) own_rt->isolate()->RemoveGCPrologueCallback(dom_gc_prologue, this);
				own_nodes.reset();
			}
			nodes = nullptr;
			own_rt.reset();
			free_dropped_elements();
		}

		rt = nullptr;
	}

#undef NATIVE

	// release GL after each task: another tab's thread may need it (webgl.h)
	struct gl_task_guard
	{
			static inline thread_local int depth = 0;

			gl_task_guard() { depth++; }

			~gl_task_guard()
			{
				if(--depth == 0) webgl::release_current();
			}
	};

#define ENGINE_SCOPE                                                                                                                       \
	gl_task_guard gl_task_;                                                                                                                \
	auto engine_scope_ = m->enter()

	engine::engine(const html::document::ptr& doc, host* h, const std::string& url, std::shared_ptr<worker_link> worker) : m(new impl)
	{
		m->doc = doc;
		m->h = h;
		m->url = url;
		m->inbox->h = h;
		m->worker_self = std::move(worker);
		m->owner = this;

		m->csp = h->content_security_policy();
		if(m->csp && m->csp->empty()) m->csp.reset();

		m->origin -= std::chrono::duration_cast<std::chrono::steady_clock::duration>(
			std::chrono::duration<double, std::milli>(std::clamp(h->navigation_age_ms(), 0.0, 60000.0)));

		m->init();
	}

	namespace
	{
		class worker_container : public document_container
		{
			public:
				uint_ptr create_font(const font_description&, const document*, font_metrics* fm) override
				{
					if(fm)
					{
						fm->font_size = 16;
						fm->height = 18;
						fm->ascent = 14;
						fm->descent = 4;
						fm->x_height = 8;
						fm->ch_width = 8;
					}
					return 1;
				}

				void delete_font(uint_ptr) override {}

				pixel_t text_width(const char* text, uint_ptr) override { return pixel_t((float) strlen(text) * 8); }

				void draw_text(uint_ptr, const char*, uint_ptr, web_color, const position&) override {}

				pixel_t pt_to_px(float pt) const override { return pixel_t(pt * 96 / 72); }

				pixel_t get_default_font_size() const override { return 16; }

				const char* get_default_font_name() const override { return "sans-serif"; }

				void draw_list_marker(uint_ptr, const list_marker&) override {}

				void load_image(const char*, const char*, bool) override {}

				void get_image_size(const char*, const char*, html::size& sz) override { sz = html::size(); }

				void draw_image(uint_ptr, const background_layer&, const std::string&, const std::string&) override {}

				void draw_solid_fill(uint_ptr, const background_layer&, const web_color&) override {}

				void draw_linear_gradient(uint_ptr, const background_layer&, const background_layer::linear_gradient&) override {}

				void draw_radial_gradient(uint_ptr, const background_layer&, const background_layer::radial_gradient&) override {}

				void draw_conic_gradient(uint_ptr, const background_layer&, const background_layer::conic_gradient&) override {}

				void draw_borders(uint_ptr, const borders&, const position&, bool) override {}

				void set_caption(const char*) override {}

				void set_base_url(const char*) override {}

				void link(const std::shared_ptr<document>&, const element::ptr&) override {}

				void on_anchor_click(const char*, const element::ptr&) override {}

				void on_mouse_event(const element::ptr&, mouse_event) override {}

				void set_cursor(const char*) override {}

				void transform_text(std::string&, text_transform) override {}

				void import_css(std::string&, const std::string&, std::string&) override {}

				void set_clip(const position&, const border_radiuses&) override {}

				void del_clip() override {}

				void get_viewport(position& viewport) const override { viewport = position(0, 0, 800, 600); }

				element::ptr create_element(const char*, const string_map&, const std::shared_ptr<document>&) override { return nullptr; }

				void get_media_features(media_features& media) const override
				{
					media.type = media_type_screen;
					media.width = 800;
					media.height = 600;
					media.device_width = 800;
					media.device_height = 600;
					media.color = 8;
					media.resolution = 96;
				}

				void get_language(std::string& language, std::string& culture) const override
				{
					language = "en";
					culture = "";
				}
		};
	} // namespace

	void set_jit_enabled(bool on)
	{
		jsb::set_jit_enabled(on);
	}

	void prepare_snapshot()
	{
		std::thread([] { engine::impl::ensure_snapshot(); }).detach();
	}

	bool write_snapshot(const std::wstring& file)
	{
		return engine::impl::ensure_snapshot() && jsb::write_snapshot(file);
	}

	void script_data(const std::string& url, const char* data, size_t len)
	{
		jsb::script_data(url, data, len);
	}

	void script_done(const std::string& url, bool ok)
	{
		jsb::script_done(url, ok);
	}

	void trim_caches()
	{
		jsb::trim_script_bodies();
		jsb::reduce_idle_memory();
		html::document::trim_preparsed();
		idb_store::trim(30000);
		engine::trim_prepared_runtime();
	}

	void set_video_codecs(std::shared_ptr<html::video_codecs> codecs)
	{
		g_video_codecs = std::move(codecs);
	}

	void set_rtc_engine(std::function<std::shared_ptr<html::rtc_engine>()> factory)
	{
		g_rtc_engine = std::move(factory);
	}

	void set_worker_container_factory(std::function<std::shared_ptr<html::document_container>()> factory)
	{
		g_worker_container_factory = std::move(factory);
	}

	bool jit_available()
	{
		return jsb::jit_available();
	}

	bool jit_active()
	{
		return jsb::jit_active();
	}

	html::document_container* inert_container()
	{
		static worker_container c;
		return &c;
	}

	void set_broadcast_relay(std::function<void(const std::string& key, const std::string& bytes)> relay)
	{
		std::lock_guard<std::mutex> guard(g_broadcast_lock);
		g_broadcast_relay = std::move(relay);
	}

	void broadcast_deliver(const std::string& key, const std::string& bytes)
	{
		std::vector<std::pair<std::shared_ptr<net_inbox>, int>> to;
		{
			std::lock_guard<std::mutex> guard(g_broadcast_lock);
			for(const auto& b : g_broadcast)
			{
				if(b.key != key) continue;
				if(auto box = b.inbox.lock()) to.emplace_back(box, b.id);
			}
		}

		for(auto& t : to)
		{
			net_event e;
			e.kind = net_event::k_broadcast;
			e.op = t.second;
			e.data = bytes;
			t.first->push(std::move(e));
		}
	}

	void window_tab_closed(uint64_t tab)
	{
		if(!tab) return;

		std::lock_guard<std::mutex> guard(g_windows_lock);
		std::erase_if(g_windows, [tab](const auto& w) { return w.second.tab == tab; });
	}

	bool tab_has_open_windows(uint64_t tab)
	{
		std::lock_guard<std::mutex> guard(g_windows_lock);
		return std::any_of(g_windows.begin(), g_windows.end(),
		                   [tab](const auto& w) { return w.second.opener_tab == tab && !w.second.opener.expired(); });
	}

	namespace
	{
		class worker_scope_host : public host
		{
				std::shared_ptr<worker_link> m_link;
				std::shared_ptr<host> m_net;

			public:
				worker_scope_host(std::shared_ptr<worker_link> link, std::shared_ptr<host> net)
					: m_link(std::move(link)), m_net(std::move(net))
				{
				}

				fetch_response fetch(const fetch_request& request) override { return m_net->fetch(request); }

				bool fetch_start(uint64_t& id, const fetch_request& request, std::shared_ptr<fetch_events> events) override
				{
					return m_net->fetch_start(id, request, std::move(events));
				}

				void fetch_cancel(uint64_t id) override { m_net->fetch_cancel(id); }

				bool websocket_open(uint64_t& id, const std::string& url, const std::vector<std::string>& protocols,
				                    std::shared_ptr<websocket_events> events) override
				{
					return m_net->websocket_open(id, url, protocols, std::move(events));
				}

				void websocket_send(uint64_t id, const std::string& data, bool binary) override { m_net->websocket_send(id, data, binary); }

				void websocket_close(uint64_t id, int code, const std::string& reason) override
				{
					m_net->websocket_close(id, code, reason);
				}

				void websocket_abort(uint64_t id) override { m_net->websocket_abort(id); }

				void wake() override { m_link->notify(); }

				bool interrupted() override { return m_link->terminated; }

				void console_message(console_level level, const std::string& text) override
				{
					m_net->console_message(level, "[worker] " + text);
				}

				void navigate(const std::string&) override {}

				void schedule(double) override {}

				void content_changed(bool) override {}

				std::string user_agent() override { return m_net->user_agent(); }

				std::string accept_language() override { return m_net->accept_language(); }

				std::string time_zone() override { return m_net->time_zone(); }

				std::string get_cookies(const std::string&) override { return ""; }

				void set_cookie(const std::string&, const std::string&) override {}

				std::shared_ptr<host> worker_host(const std::string& url) override { return m_net->worker_host(url); }
		};
	} // namespace

	void engine::impl::run_worklet_jobs(webaudio::worklet_pipe& pipe)
	{
		for(;;)
		{
			std::shared_ptr<webaudio::worklet_job> j;
			{
				std::lock_guard<std::mutex> guard(pipe.lock);
				if(pipe.queue.empty()) break;
				j = pipe.queue.front();
				pipe.queue.pop_front();
			}

			context c = cx();
			value ins = c.array();
			for(size_t i = 0; i < j->in.size(); i++)
			{
				value chans = c.array();
				for(size_t ch = 0; ch < j->in[i].size(); ch++)
					c.set_index(chans, (uint32_t) ch, c.array_buffer(j->in[i][ch].data(), j->in[i][ch].size() * sizeof(float)));
				c.set_index(ins, (uint32_t) i, chans);
			}

			value params = c.array();
			for(size_t p = 0; p < j->params.size(); p++)
				c.set_index(params, (uint32_t) p, c.array_buffer(j->params[p].data(), j->params[p].size() * sizeof(float)));

			value outs = c.array();
			for(size_t k = 0; k < j->out_channels.size(); k++)
				c.set_index(outs, (uint32_t) k, c.int32(j->out_channels[k]));

			value args[6] = {c.int32(j->node), c.num((double) j->frame), c.num(j->time), ins, params, outs};
			value r = hook("workletprocess", 6, args);

			j->out.resize(j->out_channels.size());
			if(r.is_array())
			{
				j->alive = c.to_bool(c.get_index(r, 0));
				value got = c.get_index(r, 1);
				for(uint32_t k = 0; k < (uint32_t) j->out.size() && got.is_array(); k++)
				{
					value chans = c.get_index(got, k);
					if(!chans.is_array()) continue;

					// page-controlled length
					int64_t nch = std::clamp<int64_t>(c.length(chans), 0, webaudio::max_channels);
					j->out[k].resize((size_t) nch);
					for(uint32_t ch = 0; ch < (uint32_t) nch; ch++)
					{
						uint8_t* d = nullptr;
						size_t sz = 0;
						value b = c.get_index(chans, ch);
						if(c.array_buffer_data(b, d, sz))
						{
							const float* f = reinterpret_cast<const float*>(d);
							j->out[k][ch].assign(f, f + sz / sizeof(float));
						}
					}
				}
			}

			{
				std::lock_guard<std::mutex> guard(pipe.lock);
				j->done = true;
			}
			pipe.cv.notify_all();
		}
	}

	void engine::impl::run_worker(std::shared_ptr<worker_link> link, std::shared_ptr<host> net, std::string url, std::string source,
	                              bool has_source, std::string name, bool module, std::shared_ptr<webaudio::worklet_pipe> pipe)
	{
		{
			worker_container inert;
			std::shared_ptr<html::document_container> made = g_worker_container_factory ? g_worker_container_factory() : nullptr;
			document_container* container = made ? made.get() : &inert;
			document::ptr doc = document::createFromString("<html><head></head><body></body></html>", container);

			worker_scope_host wh(link, net);
			engine e(doc, &wh, url, link);

			impl* m = e.m.get();
			auto sc = m->enter();
			{
				value args[2] = {m->cx().str(name), m->cx().boolean(module)};
				m->hook("workerinit", 2, args);
			}

			if(!has_source)
			{
				fetch_request req;
				req.url = url;
				req.headers.emplace_back("Accept", "*/*");

				fetch_response resp = net->fetch(req);
				if(resp.ok())
					source = std::move(resp.body);
				else
				{
					net_event ev;
					ev.kind = net_event::k_worker_error;
					ev.data = "Failed to load the worker script " + url + (resp.error.empty() ? "" : ": " + resp.error);
					ev.text = url;
					link->post_to_page(std::move(ev));
					m->worker_closing = true;
				}
			}

			if(!m->worker_closing && !source.empty()) m->eval_script(source, url, module);

			while(!link->terminated && !m->worker_closing)
			{
				std::deque<std::string> messages;
				{
					std::lock_guard<std::mutex> guard(link->mutex);
					messages.swap(link->messages);
					link->woken = false;
				}

				// after woken is cleared: the wake of a job that comes later stays
				if(pipe) m->run_worklet_jobs(*pipe);
				if(link->canvases_lost.exchange(false)) e.canvases_lost();

				for(const auto& msg : messages)
				{
					if(link->terminated || m->worker_closing) break;
					value buf = m->cx().array_buffer(msg);
					m->hook("workermessage", 1, &buf);
				}

				if(link->terminated || m->worker_closing) break;
				double next = e.run_tasks();
				if(link->terminated || m->worker_closing) break;

				if(next < 0 || next >= 1000) jsb::thread_idle();

				std::unique_lock<std::mutex> lock(link->mutex);
				if(!link->messages.empty() || link->woken) continue;

				link->busy = m->pending_fetches > 0 || m->codecs_busy() || !m->waiting_locks.empty() || (next >= 0 && next < 1000);

				auto ready = [&]
				{
					return !link->messages.empty() || link->woken || link->terminated;
				};

				if(next < 0)
					link->cv.wait(lock, ready);
				else
					link->cv.wait_for(lock, std::chrono::microseconds((long long) (next * 1000) + 1), ready);

				link->busy = true;
			}

			// others may wait for them, and the end of the context takes a while
			m->release_locks();
		}
		link->busy = false;
	}

	engine::engine(const html::document::ptr& doc, host* h, const std::string& url, engine& parent, const html::element::ptr& frame_element)
		: m(new impl)
	{
		m->doc = doc;
		m->h = h;
		m->url = url;
		m->inbox->h = h;
		m->parent_frame = parent.m.get();
		m->frame_element = frame_element;
		m->owner = this;

		int own = frame_element ? impl::parse_sandbox(frame_element->get_attr("sandbox")) : 0;
		int outer = parent.m->sandbox;
		m->sandbox = !own ? outer : !outer ? own : (own & outer);

		m->csp = h->content_security_policy();
		if(m->csp && m->csp->empty()) m->csp.reset();

		m->origin -= std::chrono::duration_cast<std::chrono::steady_clock::duration>(
			std::chrono::duration<double, std::milli>(std::clamp(h->navigation_age_ms(), 0.0, 60000.0)));

		m->init();
		parent.m->child_frames.push_back(m.get());
	}

	void engine::prepare_runtime()
	{
		impl::prepare_runtime_ahead();
	}

	void engine::trim_prepared_runtime()
	{
		impl::trim_prepared();
	}

	void engine::finish_prepared_runtime()
	{
		impl::finish_prepared();
	}

	engine::~engine()
	{
		// the system dialog of a request the document still waits for closes with it
		for(uint64_t id : m->webauthn_pending)
			m->h->webauthn_cancel(id);
		m->webauthn_pending.clear();
		m->blank_frames.clear();

		if(m->root_frame != m.get())
		{
			if(!m->alive())
			{
				// the root went first, or the context was never created
				if(!m->detached && m->parent_frame)
				{
					auto& v = m->parent_frame->child_frames;
					std::erase(v, m.get());
				}
				return;
			}

			impl* root = m->root_frame;
			// scripts may keep the window of a removed frame: from now on it is a detached one (dom.js 'detach')
			m->detach_window();
			m->retire();
			m->let_go();

			root->dead_frames.push_back(std::move(m));
			root->free_collected_frames();
			return;
		}
		m->shutdown();
	}

	bool engine::defer_frame_load()
	{
		if(!m->alive() || m->load_fired || !m->parent_frame || !m->parent_frame->alive() || m->frame_element.expired()) return false;

		m->load_report = true;
		return true;
	}

	void engine::frame_loaded(const html::element::ptr& el)
	{
		if(!m->alive() || !el) return;
		ENGINE_SCOPE;

		value node = m->wrap(el);
		m->dispatch(node, "load", value());

		// the document's own load waits for its frames
		if(m->alive()) m->hook("frameloaded", 1, &node);
	}

	void engine::attach_thread()
	{
		ENGINE_SCOPE;
		if(!m->alive()) return;

		jsb::attach_thread(m->cx());
	}

	static void collect_scripts(const element::ptr& el, std::vector<element::ptr>& out)
	{
		if(el->tag() == _script_)
		{
			out.push_back(el);
			return;
		}
		if(el->tag() == _template_) return;

		for(const auto& child : el->children())
		{
			collect_scripts(child, out);
		}
	}

	void engine::run_scripts()
	{
		run_parser_scripts();
		ENGINE_SCOPE;
		if(m->deferred_pending) m->run_deferred(std::chrono::steady_clock::time_point::max());
	}

	void engine::run_parser_scripts()
	{
		ENGINE_SCOPE;
		if(!m->alive() || !m->doc->root()) return;

		m->loading = true;

		// declarative shadow roots attach before scripts run
		m->hook("parsed");

		std::vector<element::ptr> scripts;
		if(!m->sandboxed(impl::sb_scripts)) collect_scripts(m->doc->root(), scripts);

		// classic scripts first, then deferred ones (non-async modules and src+defer classic scripts)
		auto deferred = [](const element::ptr& el)
		{
			std::string type = el->get_attr("type", "");
			type.erase(0, type.find_first_not_of(" \t\r\n"));
			type.erase(type.find_last_not_of(" \t\r\n") + 1);
			for(auto& ch : type)
				ch = (char) tolower((unsigned char) ch);

			const bool async = el->get_attr("async") != nullptr;
			if(type == "module") return !async;
			return el->get_attr("src") != nullptr && el->get_attr("defer") != nullptr && !async;
		};

		auto split = std::stable_partition(scripts.begin(), scripts.end(), [&](const element::ptr& el) { return !deferred(el); });

		m->deferred_scripts.assign(split, scripts.end());
		m->deferred_next = 0;
		m->deferred_pending = true;

		// external classic scripts compile on workers as they download (URLs resolved like dom.js's resolveUrl; one
		// resolved differently just compiles here)
		if(m->rt && m->root_frame == m.get())
		{
			std::string base = m->url;
			if(auto base_el = m->doc->root()->select_one("base[href]"))
			{
				if(const char* href = base_el->get_attr("href")) base = impl::resolve_url(m->url, href);
			}

			auto add = [&](const element::ptr& el)
			{
				const char* src = el->get_attr("src");
				if(!src || !*src || el->get_attr("nomodule")) return;

				std::string type = el->get_attr("type", "");
				for(auto& ch : type)
					ch = (char) tolower((unsigned char) ch);
				if(type == "module" || type == "importmap") return;

				std::string href = src;
				href.erase(0, href.find_first_not_of(" \t\r\n"));
				href.erase(href.find_last_not_of(" \t\r\n") + 1);
				if(href.empty() || !href.compare(0, 5, "data:")) return;

				m->rt->stream_script(impl::resolve_url(base, href));
			};

			for(const auto& el : scripts)
				add(el);
			for(const auto& el : m->deferred_scripts)
				add(el);
		}

		scripts.erase(split, scripts.end());

		for(const auto& script : scripts)
		{
			m->h->parser_script_due(script);
			if(!m->alive()) return;
			m->run_parser_script(script);
		}
	}

	void engine::impl::sync_document_items()
	{
		if(doc_items_generation == tree_generation || !doc || !doc->root() || !rt) return;

		// before the document object is made (a task while the context starts): the next sync does it all
		context c = cx();
		value d = document_obj.get(c);
		if(!d.is_object()) return;

		update_named_index();
		doc_items_generation = tree_generation;

		if(doc_items_seen.empty() && (!doc_items_check || doc_items.empty()))
		{
			doc_items_check = false;
			return;
		}

		// a look-up below may walk the whole tree again (a stale index entry), which fills the list again
		for(int round = 0; round < 3 && (!doc_items_seen.empty() || doc_items_check); round++)
		{
			std::vector<std::string> seen;
			seen.swap(doc_items_seen);
			for(const auto& key : seen)
			{
				if(doc_items_set.contains(key) || !document_named(key)) continue;
				if(!jsb::runtime::define_document_item(c, d, key)) continue; // location

				doc_items.push_back(key);
				doc_items_set.insert(key);
			}

			if(!doc_items_check) continue;
			doc_items_check = false;

			for(size_t i = 0; i < doc_items.size();)
			{
				if(document_named(doc_items[i]))
				{
					i++;
					continue;
				}
				jsb::runtime::delete_own(c, d, doc_items[i]);
				doc_items_set.erase(doc_items[i]);
				doc_items.erase(doc_items.begin() + (ptrdiff_t) i);
			}
		}

		doc_items_seen.clear();
	}

	void engine::impl::run_parser_script(const element::ptr& script)
	{
		sync_document_items();

		value node = wrap(script);

		auto start = std::chrono::steady_clock::now();
		hook("script", 1, &node);
		double ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - start).count();

		auto& slow = code_cache::t_timing.slowest;
		if(ms > slow[2].first)
		{
			const char* src = script->get_attr("src");
			std::string type = script->get_attr("type", "");
			slow[2] = {ms, (type == "module" ? "module " : "") + std::string(src ? src : "inline")};
			std::sort(std::begin(slow), std::end(slow), [](const auto& a, const auto& b) { return a.first > b.first; });
		}
	}

	// deferred scripts in order until the deadline (never mid-script), then DOMContentLoaded and a pending load
	bool engine::impl::run_deferred(std::chrono::steady_clock::time_point deadline)
	{
		if(deferred_next == 0)
		{
			// measure a difference, don't reset: this can run inside the parser scripts' timing on the same thread
			deferred_start = std::chrono::steady_clock::now();
			deferred_module_ms = code_cache::t_timing.module_compile_ms;
			deferred_module_count = code_cache::t_timing.modules;

			// the parser is done: readyState "interactive" (and domInteractive) comes before the deferred scripts,
			// which see it, as in Chrome
			if(!deferred_scripts.empty())
			{
				hook("interactive");
				if(!alive()) return true;
			}
		}

		bool ran = false;
		while(deferred_next < deferred_scripts.size())
		{
			// at least one per call: the deadline may already have passed
			if(ran && std::chrono::steady_clock::now() >= deadline) return false;

			ran = true;
			element::ptr script = deferred_scripts[deferred_next++];
			run_parser_script(script);
			if(!alive()) return true;
		}

		if(!deferred_scripts.empty())
		{
			char note[160];
			snprintf(note, sizeof note, "deferred scripts run: %zu in %.0f ms, module compile %.0f ms (%u modules)",
			         deferred_scripts.size(),
			         std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - deferred_start).count(),
			         code_cache::t_timing.module_compile_ms - deferred_module_ms, code_cache::t_timing.modules - deferred_module_count);
			h->perf_note(note);
		}

		deferred_scripts.clear();
		deferred_pending = false;
		scripts_done = true;

		hook("domcontentloaded");
		loading = false;

		// the host leaves the frames alone while the page loads, and a page that never changes again is not
		// laid out again: its iframes stayed empty
		h->frames_changed();
		changed_layout = changed_paint = false;

		if(changed_loading) h->content_changed(changed_loading_layout);
		changed_loading = changed_loading_layout = false;

		if(next_timer_due() >= 0 && !frozen) h->schedule(std::max(0.0, next_timer_due() - now()));
		if(!rafs.empty()) h->animation_frames_requested();

		if(load_pending)
		{
			load_pending = false;
			hook("load");
		}

		return true;
	}

	void engine::document_loaded()
	{
		ENGINE_SCOPE;
		if(!m->alive()) return;

		// after the deferred scripts and DOMContentLoaded (run by run_tasks)
		if(m->deferred_pending)
		{
			m->load_pending = true;
			return;
		}

		m->hook("load");
	}

	int engine::pending_requests() const
	{
		return m->pending_fetches;
	}

	// time one run_tasks call may take before handing the thread back (returns 0 if tasks remain)
	static constexpr int task_batch_ms = 10;
	// a timer this late runs before the network events of the next batch
	static constexpr double k_timer_starve_ms = 16;

	double engine::run_tasks()
	{
		ENGINE_SCOPE;
		if(!m->alive()) return -1;

		static const bool at_once = getenv("YURBA_HTML_JS_GC_IN_SCRIPTS") != nullptr;
		const bool collects = m->root_frame == m.get() && m->rt;
		if(collects && (m->frozen || at_once)) m->collect_garbage(0);
		if(!m->alive()) return -1;

		// a batch stops after this so the host can paint and take input (never mid-task); virtual time (yhrender,
		// tests) runs every due task
		auto deadline = m->frozen ? std::chrono::steady_clock::time_point::max()
		                          : std::chrono::steady_clock::now() + std::chrono::milliseconds(task_batch_ms);

		// deferred scripts first (run_parser_scripts), all at once: the page was painted before them, and painting
		// between batches re-laid out the growing page each time
		if(m->deferred_pending)
		{
			if(!m->run_deferred(std::chrono::steady_clock::time_point::max())) return 0;
			if(!m->alive()) return -1;
		}

		// focus fixup: a task of its own before the timers, as Chrome's after the style update that found it
		if(m->focus_fixup_due.exchange(false))
		{
			m->begin_task();
			m->fix_focus();
			m->end_task();
			if(!m->alive()) return -1;
		}

		// Timers (and postMessage/MessageChannel tasks, which are timers too) run after the network events, as
		// long as the batch has time left. A long event (a script that just loaded) used to use up every batch while
		// a page loaded, so a setTimeout(0) waited up to a second: myaccount.google.com's avatar animation then
		// finished after the header had rendered and stayed empty. A timer overdue by a frame runs first.
		int ran = 0;
		auto run_due = [&](double due_before, bool& more, bool at_least_one)
		{
			// timers created by these run next time
			std::vector<std::pair<double, int>> due;
			for(const auto& timer : m->timers)
			{
				if(timer.due <= due_before) due.emplace_back(timer.due, timer.id);
			}

			// equal times run in the order they were set (the vector's): ids don't tell, ours count down
			std::stable_sort(due.begin(), due.end(), [](const auto& a, const auto& b) { return a.first < b.first; });

			int here = 0;
			for(const auto& d : due)
			{
				if((more || std::chrono::steady_clock::now() >= deadline) && !(at_least_one && here == 0))
				{
					more = true;
					break;
				}

				double t = m->now();
				auto it = std::find_if(m->timers.begin(), m->timers.end(), [&](const timer_entry& e) { return e.id == d.second; });
				if(it == m->timers.end()) continue;

				context c = m->cx();
				value fn = it->fn.get(c);
				std::vector<value> args;
				for(auto& a : it->args)
					args.push_back(a.get(c));

				int nesting = it->nesting;
				if(it->repeat)
				{
					it->nesting = nesting = std::min(nesting + 1, 100);
					if(nesting > 5 && it->interval < 4) it->interval = 4;
					it->due = std::max(it->due + it->interval, t);
				}
				else
				{
					m->free_timer(*it);
					m->timers.erase(it);
				}

				int saved = m->timer_nesting;
				m->timer_nesting = nesting;
				m->call(fn, value(), (int) args.size(), args.data());
				m->timer_nesting = saved;

				here++;
				ran++;
				if(!m->alive()) return;
			}
		};

		bool more = false;
		if(!m->frozen) run_due(m->now() - k_timer_starve_ms, more, true);
		if(!m->alive()) return -1;

		more = m->process_net(deadline);

		double t = m->now();
		if(m->media_idle_due >= 0 && t >= m->media_idle_due) m->suspend_idle_media();
		run_due(t, more, false);
		if(!m->alive()) return -1;

		if(ran == 0)
		{
			m->begin_task();
			m->end_task();
		}

		// after the timers that are due, so that a collection holds up neither them nor the frame
		bool collected = false;
		if(collects && !m->frozen && !at_once && m->alive())
		{
			const double due = m->next_timer_due();
			const bool pause = !more && !m->loading && m->rafs.empty() && (due < 0 || due - m->now() >= k_pause_ms);
			m->report_dom_memory(pause ? impl::dom_point::pause : impl::dom_point::between);
			if(!m->alive()) return -1;
		}

		if(collects && !m->frozen && !at_once && m->alive() && m->may_collect(more))
		{
			m->collect_garbage(k_collect_ms);
			collected = true;
			if(!m->alive()) return -1;
		}

		if(more) return 0;

		double next = m->next_timer_due();
		if(next >= 0) next = std::max(0.0, next - m->now());

		// not collected: a timer is due before that, and this runs again then
		const double pump = collected ? m->rt->next_pump() : -1;
		if(pump >= 0 && (next < 0 || pump < next)) next = pump;
		return next;
	}

	bool engine::has_animation_frames() const
	{
		return !m->rafs.empty() || m->observers_dirty || (!m->media.empty() && m->media_animating());
	}

	void engine::run_animation_frame()
	{
		ENGINE_SCOPE;
		if(!m->alive()) return;

		if(!m->media.empty()) m->poll_media();
		if(m->rafs.empty() && !m->observers_dirty) return;

		auto frames = std::move(m->rafs);
		m->rafs.clear();
		auto* outer = m->running_rafs;
		m->running_rafs = &frames;

		value ts = m->cx().num(m->now());
		for(auto& f : frames)
		{
			// cancelled by a callback before it
			if(f.second.empty()) continue;
			m->call(f.second.get(m->cx()), value(), 1, &ts);
		}

		m->running_rafs = outer;

		// observations after the callbacks, so their changes are seen
		if(m->observers_dirty)
		{
			m->observers_dirty = false;
			m->hook("frame");
		}
	}

	void engine::expose_test_hooks()
	{
		ENGINE_SCOPE;
		if(!m->alive()) return;

		value global = m->cx().global_object();
		value obj = m->cx().object();
		m->cx().set(obj, "dispatch", m->dispatch_fn.get(m->cx()));
		m->cx().set(obj, "hook", m->hook_fn.get(m->cx()));
		m->cx().set(global, "__yhTest", obj);
	}

	void engine::set_test_input(test_input_fn fn)
	{
		m->test_input = std::move(fn);
	}

	void engine::freeze_time()
	{
		if(!m->frozen)
		{
			m->virtual_now = m->now();
			m->frozen = true;
		}
	}

	void engine::advance_time(double ms)
	{
		if(m->frozen) m->virtual_now += ms;
	}

	int engine::run_until_idle(double max_ms, int max_tasks, double network_wait_ms)
	{
		ENGINE_SCOPE;
		if(!m->alive()) return 0;

		freeze_time();
		double end = m->virtual_now + max_ms;
		int tasks = 0;
		auto wait_start = std::chrono::steady_clock::now();
		auto last_event = wait_start;

		while(tasks < max_tasks)
		{
			// before the inbox check: a worker posts its events before going idle
			bool workers = m->workers_busy() || m->media_busy() || !m->waiting_locks.empty();
			bool has_events;
			{
				std::lock_guard<std::mutex> guard(m->inbox->mutex);
				has_events = !m->inbox->events.empty();
			}

			if(has_events)
			{
				run_tasks();
				tasks++;
				last_event = std::chrono::steady_clock::now();
				continue;
			}

			double next = m->next_timer_due();
			bool raf = !m->rafs.empty() || m->observers_dirty || (!m->media.empty() && m->media_animating());

			// nothing due in virtual time: wait in real time for the network; sockets up to 3 s of silence
			if((next < 0 || next > end) && !raf && (m->pending_fetches > 0 || m->open_sockets > 0 || workers))
			{
				auto now = std::chrono::steady_clock::now();
				double waited = std::chrono::duration<double, std::milli>(now - wait_start).count();
				double idle = std::chrono::duration<double, std::milli>(now - last_event).count();

				if(waited >= network_wait_ms) break;
				if(m->pending_fetches == 0 && !workers && idle > 3000) break;

				std::unique_lock<std::mutex> lock(m->inbox->mutex);
				m->inbox->cv.wait_for(lock, std::chrono::milliseconds((int) std::min(100.0, network_wait_ms - waited)),
				                      [&] { return !m->inbox->events.empty(); });
				continue;
			}

			if(next < 0 && !raf) break;

			double at = raf ? m->virtual_now + 16 : next;
			if(next >= 0 && next < at) at = next;
			if(at > end) break;

			// busy workers and requests (up to 2 s) pace virtual time, so timeouts don't fire early
			double paced = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - wait_start).count();
			if((workers || (m->pending_fetches > 0 && paced < 2000)) && at > m->virtual_now)
			{
				auto before = std::chrono::steady_clock::now();
				double wait = std::min(at - m->virtual_now, 100.0);
				{
					std::unique_lock<std::mutex> lock(m->inbox->mutex);
					m->inbox->cv.wait_for(lock, std::chrono::microseconds((long long) (wait * 1000)),
					                      [&] { return !m->inbox->events.empty(); });
				}

				double elapsed = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - before).count();
				m->virtual_now = std::min(at, m->virtual_now + elapsed);
				if(m->virtual_now < at) continue;
			}

			if(at > m->virtual_now) m->virtual_now = at;

			if(raf && at >= m->virtual_now)
			{
				run_animation_frame();
				tasks++;
			}

			run_tasks();
			tasks++;
		}

		return tasks;
	}

	namespace
	{
		thread_local int t_modifiers = 0;
		thread_local int t_buttons = -1;

		void input_state(context c, value init)
		{
			c.set(init, "altKey", c.boolean(t_modifiers & 1));
			c.set(init, "ctrlKey", c.boolean(t_modifiers & 2));
			c.set(init, "metaKey", c.boolean(t_modifiers & 4));
			c.set(init, "shiftKey", c.boolean(t_modifiers & 8));
			if(t_buttons >= 0) c.set(init, "buttons", c.int32(t_buttons));
		}
	} // namespace

	void engine::set_input_state(int modifiers, int buttons)
	{
		t_modifiers = modifiers;
		t_buttons = buttons;
	}

	bool engine::click(const element::ptr& el, double x, double y, double client_x, double client_y)
	{
		ENGINE_SCOPE;
		if(!m->alive()) return false;

		element::ptr target = el;
		while(target && (impl::hidden(target) || target->is_text()))
			target = target->parent();
		if(!target) return false;

		value node = m->wrap(target);
		value init = m->cx().object();
		m->cx().set(init, "clientX", m->cx().num(client_x));
		m->cx().set(init, "clientY", m->cx().num(client_y));
		m->cx().set(init, "pageX", m->cx().num(x));
		m->cx().set(init, "pageY", m->cx().num(y));
		m->cx().set(init, "button", m->cx().int32(0));
		input_state(m->cx(), init);

		bool prevented = m->dispatch(node, "click", init);
		return prevented;
	}

	bool engine::mouse_event(const char* type, double x, double y, double client_x, double client_y, int button)
	{
		ENGINE_SCOPE;
		if(!m->alive()) return false;

		m->ensure_layout();
		auto root = m->doc->root_render();
		if(!root) return false;

		element::ptr target = root->get_element_by_point(pixel_t((float) x), pixel_t((float) y), pixel_t((float) client_x),
		                                                 pixel_t((float) client_y), nullptr);

		if(target && target->tag() == __tag_backdrop_)
		{
			if(auto par = target->parent())
			{
				auto it = std::find(par->children().begin(), par->children().end(), target);
				if(it != par->children().end() && ++it != par->children().end()) target = *it;
			}
		}

		while(target && (impl::hidden(target) || target->is_text()))
			target = target->parent();
		if(!target) target = m->doc->root();
		if(!target) return false;

		value node = m->wrap(target);
		value init = m->cx().object();
		m->cx().set(init, "clientX", m->cx().num(client_x));
		m->cx().set(init, "clientY", m->cx().num(client_y));
		m->cx().set(init, "pageX", m->cx().num(x));
		m->cx().set(init, "pageY", m->cx().num(y));
		m->cx().set(init, "button", m->cx().int32(button));
		input_state(m->cx(), init);

		bool prevented = m->dispatch(node, type, init);
		return prevented;
	}

	bool engine::key_event(const char* type, int key_code, const std::string& key, bool ctrl, bool shift, bool alt)
	{
		ENGINE_SCOPE;
		if(!m->alive()) return false;

		value init = m->cx().object();
		m->cx().set(init, "keyCode", m->cx().int32(key_code));
		m->cx().set(init, "key", m->cx().str(key));
		m->cx().set(init, "ctrlKey", m->cx().boolean(ctrl));
		m->cx().set(init, "shiftKey", m->cx().boolean(shift));
		m->cx().set(init, "altKey", m->cx().boolean(alt));

		m->ctrl_key_down = ctrl && !strcmp(type, "keydown");
		bool prevented = m->dispatch(value(), type, init); // target is document.activeElement or the document
		m->ctrl_key_down = false;
		return prevented;
	}

	void engine::print_event(bool before)
	{
		ENGINE_SCOPE;
		if(!m->alive()) return;

		value arg = value::boolean(before);
		m->hook("print", 1, &arg);
	}

	void engine::color_chosen(uint64_t id, const std::string& value_text)
	{
		ENGINE_SCOPE;
		if(!m->alive()) return;

		value args[2] = {m->cx().num(double(id)), m->cx().str(value_text)};
		m->hook("colorchosen", 2, args);
	}

	void engine::files_chosen(uint64_t id, const std::vector<std::string>& paths)
	{
		ENGINE_SCOPE;
		if(!m->alive()) return;

		value args[2] = {m->cx().num(double(id)), m->file_infos(m->cx(), paths, true)};
		m->hook("fileschosen", 2, args);
	}

	int engine::os_drag(const char* type, double x, double y, double cx, double cy, const std::vector<std::string>& types,
	                    const std::vector<std::string>& paths, const std::string& text, const std::string& html)
	{
		ENGINE_SCOPE;
		if(!m->alive()) return 0;

		m->ensure_layout();
		context c = m->cx();

		value t = c.array();
		uint32_t i = 0;
		for(const auto& s : types)
			c.set_index(t, i++, c.str(s));

		value args[8] = {c.str(type), c.num(x), c.num(y), c.num(cx), c.num(cy), t, m->file_infos(c, paths, false), c.str(text)};
		value r = m->hook("osdrag", 8, args);
		(void) html;

		int32_t effect = 0;
		c.to_int32(effect, r);
		return effect;
	}

	bool engine::text_input(const std::string& text)
	{
		ENGINE_SCOPE;
		if(!m->alive() || !m->doc || !m->doc->editing()) return false;

		value args[1] = {m->cx().str(text)};
		value r = m->hook("textinput", 1, args);
		return m->cx().to_bool(r);
	}

	void engine::selection_changed()
	{
		ENGINE_SCOPE;
		if(!m->alive()) return;

		m->hook("selectionchange");
	}

	void engine::control_event(const element::ptr& el, const char* type)
	{
		ENGINE_SCOPE;
		if(!el || !m->alive()) return;

		value node = m->wrap(el);
		value init = m->cx().object();

		// the edit an input event reports (InputEvent.inputType, data)
		if(!strcmp(type, "input"))
		{
			if(auto ctl = dynamic_cast<html::el_control*>(el.get()); ctl && ctl->is_text_field())
			{
				m->cx().set(init, "inputType", m->cx().str(ctl->input_type()));
				const std::string* data = ctl->input_data();
				m->cx().set(init, "data", data ? m->cx().str(*data) : value::null());
			}
		}

		m->dispatch(node, type, init);
	}

	bool engine::before_input(const element::ptr& el, const char* input_type, const std::string* data)
	{
		ENGINE_SCOPE;
		if(!el || !m->alive()) return false;

		value node = m->wrap(el);
		value init = m->cx().object();
		m->cx().set(init, "inputType", m->cx().str(input_type));
		m->cx().set(init, "data", data ? m->cx().str(*data) : value::null());

		return m->dispatch(node, "beforeinput", init);
	}

	bool engine::select_start(const element::ptr& node)
	{
		ENGINE_SCOPE;
		if(!node || !m->alive()) return false;

		return m->dispatch(m->wrap(node), "selectstart", m->cx().object());
	}

	int engine::pattern_matches(const std::string& pattern, const std::string& value)
	{
		ENGINE_SCOPE;
		if(!m->alive()) return -1;

		// a pattern that doesn't compile sets no constraint
		return m->cx().pattern_match(pattern, value) != 0;
	}

	void engine::focus_leaving(const element::ptr& old_el, const element::ptr& next)
	{
		ENGINE_SCOPE;
		if(!old_el || !m->alive()) return;

		// An <iframe> leaves the document with the page's focus in its frame: none has it then, and that frame's window
		// gets blur before the <iframe> does (Chrome). Other moves took the focus out of the frame already.
		impl* root = m->root_frame;
		if(impl* f = old_el->tag() == html::_iframe_ || old_el->tag() == html::_frame_ ? m->frame_of(old_el) : nullptr;
		   f && f->contains_frame(root->focus_frame))
		{
			impl* had = root->focus_frame;
			root->focus_frame = nullptr;
			if(root->view_focused) had->frame_window(false);
		}

		value args[2] = {m->wrap(old_el), next ? m->wrap(next) : value::null()};
		m->hook("focusleaving", 2, args);
	}

	void engine::focus_changed(const element::ptr& old_el, const element::ptr& new_el)
	{
		ENGINE_SCOPE;
		if(!new_el || !m->alive()) return;

		value args[2] = {old_el ? m->wrap(old_el) : value::null(), new_el ? m->wrap(new_el) : value::null()};
		m->hook("focus", 2, args);
	}

	void engine::focus_unfocusable()
	{
		if(m->focus_fixup_due.exchange(true)) return;

		if(m->h) m->h->schedule(0);
	}

	void engine::view_focus(bool focused, bool initial)
	{
		ENGINE_SCOPE;
		if(!m->alive()) return;

		m->view_focused = focused;

		// the frame with the page's focus gets it
		impl* f = m->focus_frame;
		if(!f || !f->alive() || f->window_detached) return;

		auto scope = f->enter();
		value args[2] = {f->cx().boolean(focused), f->cx().boolean(initial)};
		f->hook("viewfocus", 2, args);
	}

	void engine::frame_focus(const element::ptr& owner)
	{
		ENGINE_SCOPE;
		if(!m->alive() || m->window_detached) return;

		impl* to = owner ? m->frame_of(owner) : m.get();
		if(to) m->move_frame_focus(to);
	}

	bool engine::submit_event(const element::ptr& form, const element::ptr& submitter)
	{
		ENGINE_SCOPE;
		if(!form || !m->alive()) return false;
		if(m->forms_blocked()) return true;

		value node = m->wrap(form);
		value init = m->cx().object();
		m->cx().set(init, "submitter", submitter ? m->wrap(submitter) : value::null());

		bool prevented = m->dispatch(node, "submit", init);
		return prevented;
	}

	bool engine::wheel_event(double x, double y, double client_x, double client_y, double delta_x, double delta_y, bool cancelable,
	                         bool ctrl)
	{
		if(!m || m->wheel_any <= 0) return false;
		ENGINE_SCOPE;
		if(!m->alive()) return false;

		m->ensure_layout();
		auto root = m->doc->root_render();
		if(!root) return false;

		element::ptr target = root->get_element_by_point(pixel_t((float) x), pixel_t((float) y), pixel_t((float) client_x),
		                                                 pixel_t((float) client_y), nullptr);

		while(target && (impl::hidden(target) || target->is_text()))
			target = target->parent();
		if(!target) target = m->doc->root();
		if(!target) return false;

		value node = m->wrap(target);
		value init = m->cx().object();
		m->cx().set(init, "clientX", m->cx().num(client_x));
		m->cx().set(init, "clientY", m->cx().num(client_y));
		m->cx().set(init, "deltaX", m->cx().num(delta_x));
		m->cx().set(init, "deltaY", m->cx().num(delta_y));
		input_state(m->cx(), init);
		if(ctrl) m->cx().set(init, "ctrlKey", m->cx().boolean(true));
		m->cx().set(init, "cancelable", m->cx().boolean(cancelable));

		bool prevented = m->dispatch(node, "wheel", init);
		return prevented && cancelable;
	}

	bool engine::wheel_listeners(std::vector<element::ptr>* blocking, bool* whole)
	{
		if(whole) *whole = m->wheel_whole > 0;

		if(blocking)
		{
			for(auto it = m->wheel_blocking.begin(); it != m->wheel_blocking.end();)
			{
				if(auto el = it->second.el.lock())
				{
					blocking->push_back(el);
					++it;
				}
				else
				{
					it = m->wheel_blocking.erase(it);
				}
			}
		}

		return m->wheel_any > 0;
	}

	void engine::scroll_event()
	{
		ENGINE_SCOPE;
		if(!m->alive()) return;

		m->hook("scroll");
	}

	void engine::elements_scrolled(const std::vector<html::element::ptr>& elements)
	{
		ENGINE_SCOPE;
		if(!m->alive()) return;

		for(const auto& el : elements)
		{
			value node = m->wrap(el);
			m->hook("elscroll", 1, &node);
		}
	}

	void engine::stylesheet_loaded(const html::element::ptr& link, bool ok)
	{
		ENGINE_SCOPE;
		if(!m->alive() || !link) return;

		context c = m->cx();
		value args[2] = {m->wrap(link), c.boolean(ok)};
		m->hook("sheetload", 2, args);

		m->changed(true);
	}

	void engine::resize_event()
	{
		ENGINE_SCOPE;
		if(!m->alive()) return;

		m->hook("resize");
	}

	void engine::media_features_event()
	{
		ENGINE_SCOPE;
		if(!m->alive()) return;

		m->hook("mediafeatures");
	}

	void engine::titlebar_area_event(const position* area, bool initial)
	{
		ENGINE_SCOPE;
		if(!m->alive()) return;

		const position r = area ? *area : position();

		context c = m->cx();
		value args[] = {c.boolean(area != nullptr), c.num((float) r.x),      c.num((float) r.y),
		                c.num((float) r.width),     c.num((float) r.height), c.boolean(initial)};
		m->hook("titlebararea", (int) std::size(args), args);
	}

	void engine::animation_events(const std::vector<html::animation_event>& events)
	{
		ENGINE_SCOPE;
		if(!m->alive()) return;

		// Unlistened types are dispatched only if the path has a handler attribute; rechecked after each dispatch.
		std::map<std::string, bool> listening;

		auto has_handler_attr = [](const element::ptr& target, const std::string& type)
		{
			std::string name = "on" + type;
			std::string legacy;

			if(type == "transitionend")
				legacy = "onwebkittransitionend";
			else if(type.starts_with("animation"))
				legacy = "onwebkit" + type;

			for(auto e = target; e; e = e->parent())
			{
				if(e->get_attr(name.c_str()) || (!legacy.empty() && e->get_attr(legacy.c_str()))) return true;
			}
			return false;
		};

		for(const auto& ev : events)
		{
			if(!ev.target) continue;

			auto known = listening.find(ev.type);
			if(known == listening.end())
			{
				value type = m->cx().str(ev.type);
				known = listening.emplace(ev.type, m->cx().to_bool(m->hook("listening", 1, &type))).first;
			}

			if(!known->second && !has_handler_attr(ev.target, ev.type)) continue;
			listening.clear();

			value target = m->wrap(ev.target);
			value init = m->cx().object();
			m->cx().set(init, "bubbles", m->cx().boolean(true));
			bool is_animation = ev.type.starts_with("animation");
			m->cx().set(init, is_animation ? "animationName" : "propertyName", m->cx().str(ev.name));
			m->cx().set(init, "elapsedTime", m->cx().num(std::round(ev.elapsed * 1e6) / 1e6));
			m->cx().set(init, "pseudoElement", m->cx().str(ev.pseudo));

			m->dispatch(target, ev.type.c_str(), init);
		}
	}

	void engine::layout_event()
	{
		ENGINE_SCOPE;
		if(!m->alive()) return;

		m->hook("layout");
	}

	void engine::mouse_leave()
	{
		ENGINE_SCOPE;
		if(!m->alive()) return;

		m->hook("mouseleave");
	}

	void engine::history_traverse(int delta)
	{
		ENGINE_SCOPE;
		if(!m->alive()) return;

		value v = m->cx().int32(delta);
		m->hook("history", 1, &v);
	}

	void engine::visibility_event(bool visible)
	{
		ENGINE_SCOPE;
		if(!m->alive()) return;

		value v = m->cx().boolean(visible);
		m->hook("visibility", 1, &v);
	}

	void engine::canvases_lost()
	{
		ENGINE_SCOPE;
		if(!m->alive()) return;

		impl::each_frame(m.get(),
		                 [](impl* f)
		                 {
							 if(!f->alive() || !f->doc) return;
							 jsb::scope scope = f->enter();

							 // every bitmap, also of an element no script holds any more (a canvas a worker draws)
							 f->doc->container()->canvas_renew(0);
							 f->renew_webgl();
							 f->hook("canvaslost");

							 // after the page's own canvases: a worker's next frame goes into one of them
							 for(auto& [id, op] : f->net_ops)
							 {
								 if(!op.worker) continue;
								 op.worker->canvases_lost = true;
								 op.worker->notify();
							 }
						 });
	}

	void engine::set_background(bool background)
	{
		ENGINE_SCOPE;
		if(!m->alive()) return;

		impl* root = m->root_frame ? m->root_frame : m.get();
		if(root->rt) root->rt->set_background(background);
		root->background = background;

		impl::each_frame(root,
		                 [&](impl* f)
		                 {
							 for(auto& [id, r] : f->media)
							 {
								 auto player = r.player.lock();
								 if(!player) continue;

								 if(!background)
								 {
									 // one scrolled out of the view stays suspended
									 if(r.offscreen) continue;
									 r.hidden_since = 0;
									 player->resume_playing();
								 }
								 else if(r.running && !player->suspend_playing())
								 {
									 f->media_hidden(r); // not now: retried later
								 }
							 }
						 });
	}

	bool engine::set_media_shown(const std::shared_ptr<html::element>& el, bool shown)
	{
		ENGINE_SCOPE;
		if(!m->alive()) return false;

		impl* root = m->root_frame ? m->root_frame : m.get();
		for(auto& [id, r] : m->media)
		{
			if(r.el.lock() != el) continue;

			if(r.offscreen == !shown) return true;
			r.offscreen = !shown;

			if(!shown)
			{
				if(r.running) m->media_hidden(r);
			}
			else if(!root->background)
			{
				r.hidden_since = 0;
				if(auto player = r.player.lock()) player->resume_playing();
			}

			return true;
		}

		return false;
	}

	void engine::set_audio_muted(bool muted)
	{
		ENGINE_SCOPE;
		if(!m->alive()) return;

		impl* root = m->root_frame ? m->root_frame : m.get();
		root->audio_muted = muted;

		impl::each_frame(root,
		                 [&](impl* f)
		                 {
							 for(auto& r : f->media)
							 {
								 auto player = r.second.player.lock();
								 if(player && player->set_output_muted(muted)) r.second.quiet_volume++;
							 }

							 for(auto& a : f->audio)
								 a.second.g->set_muted(muted);
						 });

		root->update_audible();
	}

	void engine::fullscreen_exited()
	{
		ENGINE_SCOPE;
		if(!m->alive()) return;

		m->hook("fullscreenexit");
	}

	void engine::first_paint()
	{
		ENGINE_SCOPE;
		if(!m->alive()) return;

		m->hook("paint");
	}

	void engine::pip_event(const std::string& type)
	{
		ENGINE_SCOPE;
		if(!m->alive()) return;

		value args[1] = {m->cx().str(type)};
		m->hook("pip", 1, args);
	}

	void engine::embed_select(const element::ptr& el)
	{
		ENGINE_SCOPE;
		if(!el || !m->alive()) return;

		value args[1] = {m->wrap(el)};
		m->hook("embedselect", 1, args);
	}

	void engine::embed_message(const std::string& type, const std::string& json)
	{
		ENGINE_SCOPE;
		if(!m->alive()) return;

		value args[2] = {m->cx().str(type), m->cx().str(json)};
		m->hook("embed", 2, args);
	}

	void engine::embed_respond(uint64_t id, bool ok, const std::string& json)
	{
		ENGINE_SCOPE;
		if(!m->alive()) return;

		value args[3] = {m->cx().num((double) id), m->cx().boolean(ok), m->cx().str(json)};
		m->hook("embedrespond", 3, args);
	}

	void engine::notification_event(uint64_t id, const std::string& type)
	{
		ENGINE_SCOPE;
		if(!m->alive()) return;

		value args[3] = {m->cx().str("notification"), m->cx().num((double) id), m->cx().str(type)};
		m->hook("permissionevent", 3, args);
	}

	void engine::stop_capture()
	{
		ENGINE_SCOPE;
		if(!m->alive() || m->tracks.empty()) return;

		m->hook("capturestop");
	}

	void engine::permission_result(uint64_t id, const std::vector<int>& states)
	{
		ENGINE_SCOPE;
		if(!m->alive()) return;

		value arr = m->cx().array();
		uint32_t i = 0;
		for(int st : states)
			m->cx().set_index(arr, i++, m->cx().int32(st));

		value args[3] = {m->cx().str("request"), m->cx().num((double) id), arr};
		m->hook("permissionevent", 3, args);
	}

	void engine::display_result(uint64_t id, const std::string& video, const std::string& audio, const std::string& error)
	{
		ENGINE_SCOPE;
		if(!m->alive()) return;

		value args[5] = {m->cx().str("display"), m->cx().num((double) id), m->cx().str(video), m->cx().str(audio), m->cx().str(error)};
		m->hook("permissionevent", 5, args);
	}

	void engine::geolocation_result(uint64_t id, int error, double latitude, double longitude, double accuracy)
	{
		ENGINE_SCOPE;
		if(!m->alive()) return;

		value args[6] = {m->cx().str("geolocation"), m->cx().num((double) id), m->cx().int32(error),
		                 m->cx().num(latitude),      m->cx().num(longitude),   m->cx().num(accuracy)};
		m->hook("permissionevent", 6, args);
	}

	void engine::webauthn_result(uint64_t id, const std::string& json)
	{
		ENGINE_SCOPE;
		if(!m->alive() || !m->webauthn_pending.erase(id)) return;

		value args[2] = {m->cx().num((double) id), m->cx().str(json)};
		m->hook("webauthn", 2, args);
	}

	void engine::images_loaded(const std::vector<std::pair<std::string, bool>>& images)
	{
		ENGINE_SCOPE;
		if(images.empty() || !m->alive()) return;

		value urls = m->cx().array();
		value oks = m->cx().array();
		uint32_t i = 0;

		for(const auto& img : images)
		{
			m->cx().set_index(urls, i, m->cx().str(img.first));
			m->cx().set_index(oks, i, m->cx().boolean(img.second));
			i++;
		}

		value args[2] = {urls, oks};
		m->hook("image", 2, args);
	}

	void engine::image_loaded(const std::string& url, bool ok)
	{
		ENGINE_SCOPE;
		if(!m->alive()) return;

		value args[2] = {m->cx().str(url), m->cx().boolean(ok)};
		m->hook("image", 2, args);
	}

	void engine::eval(const std::string& code, const std::string& filename)
	{
		ENGINE_SCOPE;
		if(!m->alive()) return;

		m->eval_script(code, filename, false);
	}

	std::string engine::devtools_call(const std::string& method, const std::string& params)
	{
		ENGINE_SCOPE;
		if(!m->alive()) return std::string();

		value args[2] = {m->cx().str(method), m->cx().str(params)};

		m->devtools_calls++;
		value ret = m->hook("devtools", 2, args);
		m->devtools_calls--;

		std::string result = ret.is_string() ? m->cx().to_string(ret) : std::string();
		return result;
	}

	std::string engine::save_page(bool complete, const std::string& files_dir)
	{
		ENGINE_SCOPE;
		if(!m->alive()) return std::string();

		value args[2] = {value::boolean(complete), m->cx().str(files_dir)};
		value ret = m->hook("savepage", 2, args);
		return ret.is_string() ? m->cx().to_string(ret) : std::string();
	}

	void engine::devtools_message(const std::string& json)
	{
		ENGINE_SCOPE;
		if(!m->alive()) return;

		value arg = m->cx().str(json);
		m->hook("devtools-message", 1, &arg);
	}

	bool engine::blob_data(const std::string& url, std::string& data, std::string& type)
	{
		ENGINE_SCOPE;
		if(!m->alive()) return false;

		context c = m->cx();
		value arg = c.str(url);

		value ret = m->hook("blob", 1, &arg);
		if(!ret.is_array()) return false;

		value bytes = c.get_index(ret, 0);
		value buffer;
		size_t offset = 0;
		size_t length = 0;
		size_t size = 0;
		uint8_t* p = nullptr;

		if(!c.typed_array_view(bytes, buffer, offset, length) || !c.array_buffer_data(buffer, p, size) || offset + length > size)
			return false;

		data.assign((const char*) p + offset, length);
		type = c.to_string(c.get_index(ret, 1));

		return true;
	}

	std::string engine::stats() const
	{
		char buf[256];
		snprintf(buf, sizeof(buf), "layouts %d, inserts %d, attributes %d, restyles %d, queries %d", m->stat_layouts, m->stat_inserts,
		         m->stat_attrs, m->stat_restyles, m->stat_queries);
		return buf;
	}

	void engine::collect_garbage()
	{
		auto sc = m->enter();
		if(m->alive()) jsb::collect_garbage(m->cx());
	}

	size_t engine::memory_used() const
	{
		auto sc = m->enter();
		if(!m->alive()) return 0;

		return jsb::heap_used(m->cx());
	}

	size_t engine::memory_committed() const
	{
		auto sc = m->enter();
		if(!m->alive()) return 0;

		return jsb::heap_committed(m->cx());
	}

	std::string engine::memory_report() const
	{
		auto sc = m->enter();
		if(!m->alive()) return std::string();

		return jsb::heap_report(m->cx()) + " (isolates " + std::to_string(jsb::live_runtimes()) + ")";
	}

	const html::document::ptr& engine::document() const
	{
		return m->doc;
	}

	const std::string& engine::url() const
	{
		return m->url;
	}

	bool engine::loading() const
	{
		return m->loading;
	}
} // namespace yurba::html::js
