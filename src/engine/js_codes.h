#ifndef YURBA_HTML_JS_CODES_H
#define YURBA_HTML_JS_CODES_H

// what a script asks of a native, by the same names as in src/dom
namespace yurba::html::js
{
	// GL_ACTIVE_KIND in 16-webgl.js
	enum class gl_active_kind
	{
		attrib,
		uniform,
		varying,
		uniform_block_name
	};

	// GL_CLEAR_KIND in 16-webgl.js
	enum class gl_clear_kind
	{
		real,
		integer,
		unsigned_integer
	};

	// GL_ENUMS_OP in 16-webgl.js
	enum class gl_enums_op
	{
		draw_buffers,
		draw_buffers_webgl,
		invalidate,
		invalidate_sub
	};

	// GL_GET_KIND in 16-webgl.js
	enum class gl_get_kind
	{
		integer,
		real,
		boolean,
		integer64,
		unsigned_integer
	};

	// GL_GETV_KIND in 16-webgl.js
	enum class gl_getv_kind
	{
		integer,
		real,
		unsigned_integer,
		integer64
	};

	// GL_LOC_KIND in 16-webgl.js
	enum class gl_loc_kind
	{
		attrib,
		uniform,
		frag_data,
		uniform_block
	};

	// GL_LOG_KIND in 16-webgl.js
	enum class gl_log_kind
	{
		shader,
		program,
		translated_shader
	};

	// GL_MULTI_DRAW_OP in 16-webgl.js
	enum class gl_multi_draw_op
	{
		arrays,
		arrays_instanced,
		elements,
		elements_instanced
	};

	// GL_OBJ_OP in 16-webgl.js
	enum class gl_obj_op
	{
		gen,
		del,
		is,
		call,
		call_no_arg
	};

	// GL_STRINGS_OP in 16-webgl.js
	enum class gl_strings_op
	{
		feedback_varyings,
		uniform_indices
	};

	// GL_SYNC_OP in 16-webgl.js
	enum class gl_sync_op
	{
		fence,
		client_wait,
		wait,
		del,
		is,
		parameter
	};

	// ICU_VALUES in 04-intl.js
	enum class icu_values
	{
		calendars,
		collations,
		hour_cycle,
		numbering,
		zones,
		currencies
	};

	// IDB_CALL in 01-core.js
	enum class idb_call
	{
		load,
		write,
		remove,
		names,
		generation,
		load_part
	};

	// MEDIA_CALL in 07-media.js
	enum class media_call
	{
		play,
		pause,
		seek,
		volume,
		muted,
		rate,
		loop,
		preload
	};

	// MSE_CALL in 07-media.js
	enum class mse_call
	{
		remove_buffer,
		abort,
		timestamp_offset,
		append_window,
		sequence_mode,
		remove_range,
		duration,
		end_of_stream,
		source_state
	};

	// NOTIFY_CALL in 02-window.js
	enum class notify_call
	{
		show,
		close
	};

	// RECORDER_CALL in 12-capture.js
	enum class recorder_call
	{
		start,
		flush,
		pause,
		resume,
		stop
	};

	// SPEECH_CALL in 15-speech.js
	enum class speech_call
	{
		cancel,
		pause,
		resume
	};

	// STORAGE_CALL in 02-window.js
	enum class storage_call
	{
		get,
		set,
		remove,
		clear,
		keys
	};

	// OP in 11-audio.js
	enum class wa_call
	{
		create,
		param,
		automate,
		cancel,
		param_value,
		prop,
		connect,
		connect_param,
		disconnect,
		start,
		stop,
		release,
		time,
		running,
		close,
		buffer,
		curve,
		wave,
		iir,
		analyser,
		reduction,
		script_output,
		render,
		make_buffer,
		drop_buffer
	};

	// WA_EVENT in 11-audio.js
	enum class wa_event
	{
		source_ended = 1,
		script_input,
		offline_done,
		decoded,
		audible_changed
	};

	// WEBAUTHN_CALL in 22-webauthn.js
	enum class webauthn_call
	{
		request,
		cancel,
		pick
	};
} // namespace yurba::html::js

#endif // YURBA_HTML_JS_CODES_H
