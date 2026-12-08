FROM python:3.12-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1 HF_HOME=/models
WORKDIR /srv
# CPU-only PyTorch first, so timm doesn't pull the multi-GB CUDA build
RUN pip install torch==2.9.1 torchvision==0.24.1 --index-url https://download.pytorch.org/whl/cpu
COPY requirements.txt .
RUN pip install -r requirements.txt
# Bake the weights (~45 MB) into the image so the service runs offline
RUN python -c "import timm; timm.create_model('hf-hub:1aurent/resnet18.tiatoolbox-kather100k', pretrained=True)"
ENV HF_HUB_OFFLINE=1
COPY main.py .
EXPOSE 8000
CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8000"]
