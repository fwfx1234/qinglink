package com.qinglink.mobile

import android.Manifest
import android.app.Activity
import android.content.ContentUris
import android.content.ContentValues
import android.content.pm.PackageManager
import android.media.MediaScannerConnection
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.provider.MediaStore
import io.flutter.plugin.common.MethodCall
import io.flutter.plugin.common.MethodChannel
import java.io.File
import java.util.concurrent.Executors

/**
 * 把应用私有目录里的已下载文件同步一份到手机公共下载目录（`Download/QingLink/`）。
 *
 * Android 10+ 走 MediaStore.Downloads，无需存储权限；Android 9 及以下写
 * 公共 Download 目录并按需申请 WRITE_EXTERNAL_STORAGE。
 * 通道名：`com.qinglink.mobile/public_storage`
 */
class PublicStorageChannel(private val activity: Activity) :
    MethodChannel.MethodCallHandler {

    companion object {
        const val CHANNEL = "com.qinglink.mobile/public_storage"
        private const val REQUEST_WRITE = 4301
        private const val SUBDIR = "QingLink"
        private const val RELATIVE_PATH = "Download/QingLink/"
    }

    private val main = Handler(Looper.getMainLooper())
    private val executor = Executors.newSingleThreadExecutor()
    private var pending: Pair<File, MethodChannel.Result>? = null

    override fun onMethodCall(call: MethodCall, result: MethodChannel.Result) {
        when (call.method) {
            "save" -> {
                val path = call.argument<String>("path")
                val name = call.argument<String>("fileName")
                if (path.isNullOrEmpty() || name.isNullOrEmpty()) {
                    result.error("INVALID_ARGUMENT", "缺少文件路径或名称", null)
                    return
                }
                val source = File(path)
                if (!source.isFile) {
                    result.error("NOT_FOUND", "源文件不存在", null)
                    return
                }
                val safeName = name.replace('\\', '_').replace('/', '_')
                if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q &&
                    activity.checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE)
                    != PackageManager.PERMISSION_GRANTED
                ) {
                    pending = source to result
                    activity.requestPermissions(
                        arrayOf(Manifest.permission.WRITE_EXTERNAL_STORAGE),
                        REQUEST_WRITE,
                    )
                    return
                }
                copyAsync(source, safeName, result)
            }
            else -> result.notImplemented()
        }
    }

    /** 由 MainActivity 转发 WRITE_EXTERNAL_STORAGE 授权结果。 */
    fun onRequestPermissionsResult(requestCode: Int, grantResults: IntArray) {
        if (requestCode != REQUEST_WRITE) return
        val current = pending ?: return
        pending = null
        val (source, result) = current
        if (grantResults.firstOrNull() == PackageManager.PERMISSION_GRANTED) {
            copyAsync(source, source.name, result)
        } else {
            result.error("PERMISSION_DENIED", "缺少存储权限，请改用「另存为」选择位置", null)
        }
    }

    private fun copyAsync(
        source: File,
        safeName: String,
        result: MethodChannel.Result,
    ) {
        executor.execute {
            try {
                val info = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    copyViaMediaStore(source, safeName)
                } else {
                    copyToLegacyDownloads(source, safeName)
                }
                main.post { result.success(info) }
            } catch (error: Exception) {
                main.post {
                    result.error(
                        "SAVE_FAILED",
                        error.message ?: "保存到手机存储失败",
                        null,
                    )
                }
            }
        }
    }

    private fun copyViaMediaStore(
        source: File,
        safeName: String,
    ): Map<String, Any> {
        val existing = queryByName(safeName)
        if (existing != null) {
            if (existing.second == source.length()) {
                return resultMap(existing.first, safeName, alreadyExists = true)
            }
            // 同名但大小不同视为新版本，替换旧条目，避免产生 "(1)" 副本。
            activity.contentResolver.delete(existing.first, null, null)
        }
        val values = ContentValues().apply {
            put(MediaStore.Downloads.DISPLAY_NAME, safeName)
            put(MediaStore.Downloads.MIME_TYPE, "application/octet-stream")
            put(MediaStore.Downloads.RELATIVE_PATH, RELATIVE_PATH)
            put(MediaStore.Downloads.IS_PENDING, 1)
        }
        val uri = activity.contentResolver.insert(
            MediaStore.Downloads.EXTERNAL_CONTENT_URI,
            values,
        ) ?: throw IllegalStateException("无法在下载目录创建文件")
        try {
            val out = activity.contentResolver.openOutputStream(uri)
                ?: throw IllegalStateException("无法写入下载目录")
            out.use { output ->
                source.inputStream().use { input -> input.copyTo(output, 64 * 1024) }
            }
            values.clear()
            values.put(MediaStore.Downloads.IS_PENDING, 0)
            activity.contentResolver.update(uri, values, null, null)
        } catch (error: Exception) {
            activity.contentResolver.delete(uri, null, null)
            throw error
        }
        return resultMap(uri, safeName, alreadyExists = false)
    }

    private fun queryByName(name: String): Pair<Uri, Long>? {
        val projection = arrayOf(
            MediaStore.Downloads._ID,
            MediaStore.MediaColumns.SIZE,
        )
        val selection =
            "${MediaStore.Downloads.DISPLAY_NAME}=? AND ${MediaStore.Downloads.RELATIVE_PATH}=?"
        val cursor = activity.contentResolver.query(
            MediaStore.Downloads.EXTERNAL_CONTENT_URI,
            projection,
            selection,
            arrayOf(name, RELATIVE_PATH),
            null,
        ) ?: return null
        return cursor.use {
            if (!it.moveToFirst()) return@use null
            val id = it.getLong(it.getColumnIndexOrThrow(MediaStore.Downloads._ID))
            val size = it.getLong(it.getColumnIndexOrThrow(MediaStore.MediaColumns.SIZE))
            ContentUris.withAppendedId(
                MediaStore.Downloads.EXTERNAL_CONTENT_URI,
                id,
            ) to size
        }
    }

    private fun copyToLegacyDownloads(
        source: File,
        safeName: String,
    ): Map<String, Any> {
        val dir = File(
            Environment.getExternalStoragePublicDirectory(
                Environment.DIRECTORY_DOWNLOADS,
            ),
            SUBDIR,
        )
        if (!dir.exists() && !dir.mkdirs()) {
            throw IllegalStateException("无法创建手机下载目录")
        }
        val target = File(dir, safeName)
        if (target.isFile && target.length() == source.length()) {
            return resultMap(Uri.fromFile(target), safeName, alreadyExists = true)
        }
        source.copyTo(target, overwrite = true)
        MediaScannerConnection.scanFile(
            activity,
            arrayOf(target.absolutePath),
            null,
            null,
        )
        return resultMap(Uri.fromFile(target), safeName, alreadyExists = false)
    }

    private fun resultMap(
        uri: Uri,
        safeName: String,
        alreadyExists: Boolean,
    ): Map<String, Any> = mapOf(
        "uri" to uri.toString(),
        "displayName" to safeName,
        "path" to "$RELATIVE_PATH$safeName",
        "alreadyExists" to alreadyExists,
    )
}
