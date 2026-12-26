import { DatePipe, DecimalPipe } from '@angular/common';
import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { MatTableModule } from '@angular/material/table';
import {
  CollectionReportDto,
  CollectionReportRowDto,
  CollectionStatus,
  PaymentAccountDto
} from '../../core/models/api.models';
import { ApiService } from '../../core/services/api.service';
import { NotificationService } from '../../core/services/notification.service';

@Component({
  selector: 'app-collection-reports',
  standalone: true,
  imports: [
    DatePipe,
    DecimalPipe,
    ReactiveFormsModule,
    MatTableModule,
    MatButtonModule,
    MatFormFieldModule,
    MatInputModule,
    MatSelectModule,
    MatCheckboxModule
  ],
  templateUrl: './collection-reports.component.html',
  styleUrl: './collection-reports.component.scss'
})
export class CollectionReportsComponent implements OnInit {
  private readonly fb = inject(FormBuilder);
  private readonly api = inject(ApiService);
  private readonly notification = inject(NotificationService);

  readonly CollectionStatus = CollectionStatus;
  readonly accounts = signal<PaymentAccountDto[]>([]);
  readonly report = signal<CollectionReportDto | null>(null);
  readonly loading = signal(false);
  readonly actingOrderId = signal<string | null>(null);
  readonly rows = computed(() => this.report()?.items ?? ([] as CollectionReportRowDto[]));
  readonly displayedColumns = [
    'createdAt',
    'orderNo',
    'method',
    'account',
    'cash',
    'online',
    'status',
    'payer',
    'actions'
  ];

  readonly filters = this.fb.nonNullable.group({
    from: [this.toInputDate(new Date()), Validators.required],
    to: [this.toInputDate(new Date()), Validators.required],
    useBusinessDay: [false],
    paymentAccountId: [''],
    collectionStatus: ['' as '' | `${CollectionStatus}`]
  });

  ngOnInit(): void {
    this.api.getPaymentAccounts(false, false).subscribe({
      next: accounts => this.accounts.set(accounts),
      error: () => this.accounts.set([])
    });
    this.load();
  }

  load(): void {
    if (this.filters.invalid) {
      this.filters.markAllAsTouched();
      return;
    }

    const { from, to, useBusinessDay, paymentAccountId, collectionStatus } = this.filters.getRawValue();
    this.loading.set(true);
    this.api
      .getCollectionReport(
        from,
        to,
        useBusinessDay,
        paymentAccountId || null,
        collectionStatus === '' ? null : (Number(collectionStatus) as CollectionStatus)
      )
      .subscribe({
        next: report => {
          this.report.set(report);
          this.loading.set(false);
        },
        error: (err: { error?: { detail?: string } }) => {
          this.loading.set(false);
          this.notification.error(err?.error?.detail ?? 'Failed to load collection report.');
        }
      });
  }

  export(format: 'xlsx' | 'pdf'): void {
    if (this.filters.invalid) {
      this.filters.markAllAsTouched();
      return;
    }
    const { from, to, useBusinessDay, paymentAccountId, collectionStatus } = this.filters.getRawValue();
    this.api.downloadCollectionReportExport(
      format,
      from,
      to,
      useBusinessDay,
      paymentAccountId || null,
      collectionStatus === '' ? null : (Number(collectionStatus) as CollectionStatus)
    );
  }

  canSettle(row: CollectionReportRowDto): boolean {
    return row.onlineAmount > 0 && (row.collectionStatus === 'Claimed' || row.collectionStatus === 'Missing');
  }

  markReceived(row: CollectionReportRowDto): void {
    this.actingOrderId.set(row.orderId);
    this.api.receiveOrderPayment(row.orderId).subscribe({
      next: () => {
        this.actingOrderId.set(null);
        this.notification.success(`${row.orderNo} marked received.`);
        this.load();
      },
      error: (err: { error?: { detail?: string } }) => {
        this.actingOrderId.set(null);
        this.notification.error(err?.error?.detail ?? 'Failed to mark payment received.');
      }
    });
  }

  markMissing(row: CollectionReportRowDto): void {
    this.actingOrderId.set(row.orderId);
    this.api.markOrderPaymentMissing(row.orderId).subscribe({
      next: () => {
        this.actingOrderId.set(null);
        this.notification.success(`${row.orderNo} marked missing.`);
        this.load();
      },
      error: (err: { error?: { detail?: string } }) => {
        this.actingOrderId.set(null);
        this.notification.error(err?.error?.detail ?? 'Failed to mark payment missing.');
      }
    });
  }

  private toInputDate(date: Date): string {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
}
