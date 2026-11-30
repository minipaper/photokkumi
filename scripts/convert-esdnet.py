#!/usr/bin/env python3
"""
Convert ESDNet (ECCV 2022, CVMI-Lab/UHDM) PyTorch weights (`mix.pth`) to ONNX (opset 17)
with dynamic H/W axes (multiples of 32) for local offline inference in PhotoKkumi.

Usage:
  python3 -I scripts/convert-esdnet.py <path/to/mix.pth> <output_dir> [--fp16]

Notes:
  - Architecture definition follows CVMI-Lab/UHDM (Apache-2.0) `model/nets.py`
    with multi-scale training heads (out_2, out_3) omitted at export time so only
    the full-resolution output `out_1` is computed.
  - Loads weights strictly with `weights_only=True`.
"""
import argparse
import hashlib
import os
import time
import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F
import onnx
import onnxruntime as ort


class Conv(nn.Module):
    def __init__(self, in_channel, out_channel, kernel_size, dilation_rate=1, padding=0, stride=1):
        super().__init__()
        self.conv = nn.Conv2d(
            in_channels=in_channel, out_channels=out_channel,
            kernel_size=kernel_size, stride=stride, padding=padding,
            bias=True, dilation=dilation_rate,
        )

    def forward(self, x):
        return self.conv(x)


class ConvRelu(nn.Module):
    def __init__(self, in_channel, out_channel, kernel_size, dilation_rate=1, padding=0, stride=1):
        super().__init__()
        self.conv = nn.Sequential(
            nn.Conv2d(
                in_channels=in_channel, out_channels=out_channel,
                kernel_size=kernel_size, stride=stride, padding=padding,
                bias=True, dilation=dilation_rate,
            ),
            nn.ReLU(inplace=True),
        )

    def forward(self, x):
        return self.conv(x)


class RDB(nn.Module):
    def __init__(self, in_channel, d_list, inter_num):
        super().__init__()
        self.d_list = d_list
        self.conv_layers = nn.ModuleList()
        c = in_channel
        for d in d_list:
            self.conv_layers.append(ConvRelu(c, inter_num, 3, dilation_rate=d, padding=d))
            c += inter_num
        self.conv_post = Conv(c, in_channel, 1)

    def forward(self, x):
        t = x
        for layer in self.conv_layers:
            t = torch.cat([layer(t), t], dim=1)
        return self.conv_post(t) + x


class DB(nn.Module):
    def __init__(self, in_channel, d_list, inter_num):
        super().__init__()
        self.d_list = d_list
        self.conv_layers = nn.ModuleList()
        c = in_channel
        for d in d_list:
            self.conv_layers.append(ConvRelu(c, inter_num, 3, dilation_rate=d, padding=d))
            c += inter_num
        self.conv_post = Conv(c, in_channel, 1)

    def forward(self, x):
        t = x
        for layer in self.conv_layers:
            t = torch.cat([layer(t), t], dim=1)
        return self.conv_post(t)


class CSAF(nn.Module):
    def __init__(self, in_chnls, ratio=4):
        super().__init__()
        self.squeeze = nn.AdaptiveAvgPool2d((1, 1))
        self.compress1 = nn.Conv2d(in_chnls, in_chnls // ratio, 1, 1, 0)
        self.compress2 = nn.Conv2d(in_chnls // ratio, in_chnls // ratio, 1, 1, 0)
        self.excitation = nn.Conv2d(in_chnls // ratio, in_chnls, 1, 1, 0)

    def forward(self, x0, x2, x4):
        out = torch.cat([self.squeeze(x0), self.squeeze(x2), self.squeeze(x4)], dim=1)
        out = F.relu(self.compress1(out))
        out = F.relu(self.compress2(out))
        out = torch.sigmoid(self.excitation(out))
        w0, w2, w4 = torch.chunk(out, 3, dim=1)
        return x0 * w0 + x2 * w2 + x4 * w4


class SAM(nn.Module):
    def __init__(self, in_channel, d_list, inter_num):
        super().__init__()
        self.basic_block = DB(in_channel, d_list, inter_num)
        self.basic_block_2 = DB(in_channel, d_list, inter_num)
        self.basic_block_4 = DB(in_channel, d_list, inter_num)
        self.fusion = CSAF(3 * in_channel)

    def forward(self, x):
        x_0 = x
        x_2 = F.interpolate(x, scale_factor=0.5, mode="bilinear", align_corners=False)
        x_4 = F.interpolate(x, scale_factor=0.25, mode="bilinear", align_corners=False)
        y_0 = self.basic_block(x_0)
        y_2 = F.interpolate(self.basic_block_2(x_2), scale_factor=2, mode="bilinear", align_corners=False)
        y_4 = F.interpolate(self.basic_block_4(x_4), scale_factor=4, mode="bilinear", align_corners=False)
        return x + self.fusion(y_0, y_2, y_4)


class EncoderLevel(nn.Module):
    def __init__(self, feature_num, inter_num, level, sam_number):
        super().__init__()
        self.rdb = RDB(feature_num, (1, 2, 1), inter_num)
        self.sam_blocks = nn.ModuleList([
            SAM(feature_num, (1, 2, 3, 2, 1), inter_num) for _ in range(sam_number)
        ])
        if level < 3:
            self.down = nn.Sequential(
                nn.Conv2d(feature_num, 2 * feature_num, kernel_size=3, stride=2, padding=1, bias=True),
                nn.ReLU(inplace=True),
            )
        self.level = level

    def forward(self, x):
        out = self.rdb(x)
        for sam in self.sam_blocks:
            out = sam(out)
        if self.level < 3:
            return out, self.down(out)
        return out


class Encoder(nn.Module):
    def __init__(self, feature_num, inter_num, sam_number):
        super().__init__()
        self.conv_first = nn.Sequential(
            nn.Conv2d(12, feature_num, kernel_size=5, stride=1, padding=2, bias=True),
            nn.ReLU(inplace=True),
        )
        self.encoder_1 = EncoderLevel(feature_num, inter_num, level=1, sam_number=sam_number)
        self.encoder_2 = EncoderLevel(2 * feature_num, inter_num, level=2, sam_number=sam_number)
        self.encoder_3 = EncoderLevel(4 * feature_num, inter_num, level=3, sam_number=sam_number)

    def forward(self, x):
        x = F.pixel_unshuffle(x, 2)
        x = self.conv_first(x)
        y1, d1 = self.encoder_1(x)
        y2, d2 = self.encoder_2(d1)
        y3 = self.encoder_3(d2)
        return y1, y2, y3


class DecoderLevel(nn.Module):
    def __init__(self, feature_num, inter_num, sam_number):
        super().__init__()
        self.rdb = RDB(feature_num, (1, 2, 1), inter_num)
        self.sam_blocks = nn.ModuleList([
            SAM(feature_num, (1, 2, 3, 2, 1), inter_num) for _ in range(sam_number)
        ])
        self.conv = Conv(feature_num, 12, kernel_size=3, padding=1)

    def forward(self, x, feat=True):
        x = self.rdb(x)
        for sam in self.sam_blocks:
            x = sam(x)
        if feat:
            return None, F.interpolate(x, scale_factor=2, mode="bilinear", align_corners=False)
        return F.pixel_shuffle(self.conv(x), 2)


class Decoder(nn.Module):
    def __init__(self, en_num, feature_num, inter_num, sam_number):
        super().__init__()
        self.preconv_3 = ConvRelu(4 * en_num, feature_num, 3, padding=1)
        self.decoder_3 = DecoderLevel(feature_num, inter_num, sam_number)
        self.preconv_2 = ConvRelu(2 * en_num + feature_num, feature_num, 3, padding=1)
        self.decoder_2 = DecoderLevel(feature_num, inter_num, sam_number)
        self.preconv_1 = ConvRelu(en_num + feature_num, feature_num, 3, padding=1)
        self.decoder_1 = DecoderLevel(feature_num, inter_num, sam_number)

    def forward(self, y1, y2, y3):
        _, feat3 = self.decoder_3(self.preconv_3(y3), feat=True)
        _, feat2 = self.decoder_2(self.preconv_2(torch.cat([y2, feat3], dim=1)), feat=True)
        return self.decoder_1(self.preconv_1(torch.cat([y1, feat2], dim=1)), feat=False)


class ESDNet(nn.Module):
    def __init__(self, en_feature_num=48, en_inter_num=32, de_feature_num=64, de_inter_num=32, sam_number=1):
        super().__init__()
        self.encoder = Encoder(en_feature_num, en_inter_num, sam_number)
        self.decoder = Decoder(en_feature_num, de_feature_num, de_inter_num, sam_number)

    def forward(self, x):
        y1, y2, y3 = self.encoder(x)
        return self.decoder(y1, y2, y3)


def sha256_file(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def main():
    parser = argparse.ArgumentParser(description="Convert ESDNet mix.pth to ONNX (opset 17).")
    parser.add_argument("pth_path", help="Path to downloaded mix.pth weights")
    parser.add_argument("out_dir", help="Directory to write ONNX file(s)")
    parser.add_argument("--fp16", action="store_true", help="Also emit esdnet_fp16.onnx")
    args = parser.parse_args()

    os.makedirs(args.out_dir, exist_ok=True)
    model = ESDNet(48, 32, 64, 32, 1)
    state = torch.load(args.pth_path, map_location="cpu", weights_only=True)
    model.load_state_dict(state, strict=True)
    model.eval()

    fp32_path = os.path.join(args.out_dir, "esdnet_fp32.onnx")
    dummy = torch.randn(1, 3, 256, 256)
    t0 = time.time()
    torch.onnx.export(
        model,
        dummy,
        fp32_path,
        export_params=True,
        opset_version=17,
        do_constant_folding=True,
        input_names=["input"],
        output_names=["output"],
        dynamic_axes={"input": {2: "height", 3: "width"}, "output": {2: "height", 3: "width"}},
        dynamo=False,
    )
    print(f"Exported {fp32_path} in {time.time() - t0:.2f}s")
    onnx_model = onnx.load(fp32_path)
    onnx.checker.check_model(onnx_model)

    size32 = os.path.getsize(fp32_path)
    print(f"fp32: {size32:,} bytes ({size32 / (1024 * 1024):.2f} MB), sha256={sha256_file(fp32_path)}")

    sess = ort.InferenceSession(fp32_path, providers=["CPUExecutionProvider"])
    for (h, w) in [(256, 256), (384, 512), (512, 512)]:
        x = torch.rand(1, 3, h, w)
        with torch.no_grad():
            ref = model(x).numpy()
        out = sess.run(None, {"input": x.numpy()})[0]
        print(f"verify {h}x{w}: max_diff={np.abs(ref - out).max():.6f}")

    if args.fp16:
        from onnxconverter_common import float16
        fp16_path = os.path.join(args.out_dir, "esdnet_fp16.onnx")
        fp16_model = float16.convert_float_to_float16(onnx_model, keep_io_types=True)
        onnx.save(fp16_model, fp16_path)
        onnx.checker.check_model(fp16_path)
        size16 = os.path.getsize(fp16_path)
        print(f"fp16: {size16:,} bytes ({size16 / (1024 * 1024):.2f} MB), sha256={sha256_file(fp16_path)}")


if __name__ == "__main__":
    main()
