FROM python:3.11-slim
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY server.py .
COPY realtime_service.py .
COPY task_service.py .
COPY local_ocr.py .
COPY data ./data
COPY web ./web
ENV PORT=7860
ENV HOSTED_PREVIEW=1
EXPOSE 7860
CMD ["python", "server.py"]
